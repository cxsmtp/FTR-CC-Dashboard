// The Cx Credits Calculator hosted in the command center: the calculator’s calculator page (public/calculator/page.js)
// with its requests answered by this server, per team, instead of by the browser (the calculator’s standalone.js). The account
// bar above it ties each account to its Salesforce opportunity or account (required before a report can be made),
// its accountable SE and its team, and shows its primary report and what was shared with the customer.

import { initCalculator } from './page.js';
import { emailList, sfRead, showToast, sureParts } from '../links.js';
import { OPS, THEMES as ACCENTS, applyKeptTheme, applyOps, applyTheme } from '../theme.js';
import { startHelpTips } from '../help-tips.js';

const ADMIN_PERMS = ['settings.manage', 'security.sso', 'security.https', 'system.update', 'backup.manage'];
const OPEN_KEY = 'mz-calc-customer';
const TEAM_KEY = 'cc-calc-team';

const fail = (status, message) => Object.assign(new Error(message), { status });


export async function startHosted() {
  // The look the dashboard last had on this device, at once; then this person's own, from the server.
  applyKeptTheme();
  // This person's settings (the page itself is the same for everyone, so it is cached).
  let cfg = {};
  // Asked for at once, in parallel, as soon as the team is known: what the calculator asks for first anyway.
  const early = new Map();
  const earlyAt = Date.now();
  const EARLY_MS = 6000; // how long an early answer serves the same question again
  // The account named at start is being opened: the start screen waits for it.
  let opening = false;
  const openingDone = () => {
    if (!opening) return;
    opening = false;
    document.documentElement.removeAttribute('data-opening');
    document.getElementById('hc-opening')?.remove();
  };
  // Who you are here (teams, permissions, the token changes are sent with): asked twice before giving up, and without
  // it the calculator does not start half-working (nothing could be saved): it says so.
  let loaded = false;
  for (let attempt = 0; attempt < 2 && !loaded; attempt++) {
    try {
      const res = await fetch('/api/cc/calc-config', { credentials: 'same-origin', headers: { Accept: 'application/json' } });
      if (res.status === 401) {
        location.href = `/#/login?next=${encodeURIComponent(location.pathname + location.search)}`;
        return;
      }
      if (!res.ok) throw new Error(String(res.status));
      cfg = await res.json();
      loaded = true;
    } catch {
      if (attempt === 0) await new Promise((r) => setTimeout(r, 900));
    }
  }
  if (!loaded) {
    openingDone();
    const note = document.createElement('p');
    note.className = 'hc-warn-box';
    note.setAttribute('role', 'alert');
    note.innerHTML = '<b>The calculator could not load your settings.</b> The command center did not answer (a dropped connection, or an update under way). ';
    const again = document.createElement('button');
    again.type = 'button';
    again.className = 'primary sm';
    again.textContent = 'Load again';
    again.onclick = () => location.reload();
    note.append(again);
    (document.getElementById('hc-account') ?? document.body).prepend(note);
    return;
  }
  const $ = (id) => document.getElementById(id);
  const esc = (text) => String(text ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);
  const perms = new Set(cfg.permissions ?? []);
  const params = new URLSearchParams(location.search);
  // In a meeting with the customer: only the calculator, its projections and the report, nothing of ours around it.
  const meeting = params.get('meeting') === '1';
  if (meeting) document.documentElement.dataset.meeting = 'on';
  if (cfg.impersonating && !meeting) {
    const bar = document.createElement('div');
    bar.className = 'imp-bar';
    bar.setAttribute('role', 'status');
    bar.innerHTML = `<span class="imp-dot"></span><span>You are signed in as <b>${esc(cfg.user?.name)}</b> (${esc(cfg.roleName)}): recorded as ${esc(cfg.impersonating.by.name || cfg.impersonating.by.email)} acting as them.</span><button type="button" class="sm">Back to my own account</button>`;
    bar.querySelector('button').onclick = async () => {
      await fetch('/api/auth/impersonate/stop', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': cfg.csrf ?? '' }, body: '{}' }).catch(() => {});
      location.href = '/#/people';
    };
    document.body.prepend(bar);
  }
  /** "Are you sure?", in the page's own dialog (never the browser's grey box): resolves true when confirmed. */
  const sure = (message) =>
    new Promise((resolve) => {
      const { question, rest, danger, verb } = sureParts(message);
      const dlg = document.createElement('dialog');
      dlg.className = 'hc-dialog hc-sure';
      dlg.setAttribute('role', 'alertdialog');
      dlg.innerHTML = `<form method="dialog"><p class="hc-sure-q">${esc(question)}</p>${rest.map((x) => `<p class="hint">${esc(x)}</p>`).join('')}<div class="hc-dialog-actions"><button value="cancel" class="ghost"${danger ? ' autofocus' : ''}>Cancel</button><button value="ok" class="${danger ? 'ghost hc-danger' : 'primary'}"${danger ? '' : ' autofocus'}>${esc(verb)}</button></div></form>`;
      document.body.append(dlg);
      dlg.addEventListener('close', () => {
        resolve(dlg.returnValue === 'ok');
        dlg.remove();
      });
      dlg.showModal();
    });
  const toast = (message, kind = '', ms = 6000) => showToast($('toast'), message, kind, ms);
  const setStatus = (id, message, kind = '') => {
    const el = $(id);
    if (!el) return;
    el.textContent = message;
    el.className = `status ${kind}`;
  };
  const showError = (id, error) => setStatus(id, error.message, 'error');
  const fmtDateTime = (iso) => (iso ? new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '');
  const num = (n) => (Number.isFinite(Number(n)) ? Math.round(Number(n)).toLocaleString() : '—');

  // ---- The team (region) worked in ----------------------------------------------------------------
  const teams = Array.isArray(cfg.teams) ? cfg.teams : [];
  let team = params.get('team') || (() => {
    try {
      return localStorage.getItem(TEAM_KEY) || '';
    } catch {
      return '';
    }
  })();
  if (!teams.some((t) => t.id === team)) team = teams.some((t) => t.id === cfg.ownTeamId) ? cfg.ownTeamId : teams[0]?.id ?? '';
  // Remembered with the account opened in it (OPEN_KEY): the next visit opens that account in its own team at once,
  // not in another team first (where it is not found) and then again.
  try {
    if (team) localStorage.setItem(TEAM_KEY, team);
  } catch {}
  $('hc-team').innerHTML = teams.map((t) => `<option value="${esc(t.id)}" title="${esc(t.path)}"${t.id === team ? ' selected' : ''}>${esc(t.path.split(' › ').pop())}</option>`).join('');
  $('hc-team').disabled = teams.length < 2;
  if (params.get('account')) {
    try {
      localStorage.setItem(OPEN_KEY, params.get('account'));
    } catch {}
  }
  // The account to open is known already (the address names it): its figures and its details are asked for now, with
  // the list and the connection's state, instead of one after another as the calculator gets to them. Without one in
  // the address the calculator starts fresh (the menu's Calculator), so nothing of the last account is asked for or
  // said to be opening.
  {
    const openId = params.get('account') || '';
    const ask = (path) => {
      const p = server(path);
      p.catch(() => {});
      early.set(path, p);
    };
    // Everything the page asks for as it opens, at once: the list, the lights, the work under way, and for the account
    // named in the address its figures, its details and its reports (they were asked for one wave after another).
    for (const path of ['/api/projections', '/api/status', '/api/cc/cxone/status', '/api/cc/work', ...(openId ? [`/api/projections/${encodeURIComponent(openId)}`, `/api/cc/accounts/${encodeURIComponent(openId)}`, `/api/projections/reports?customer=${encodeURIComponent(openId)}`, '/api/projections/git/connections'] : [])]) ask(path);
    setTimeout(() => early.clear(), EARLY_MS + 1000);
    // While that account is on its way, the page says it is opening it, instead of the empty "new account" start.
    if (openId) {
      opening = true;
      document.documentElement.setAttribute('data-opening', '');
      const note = document.createElement('p');
      note.id = 'hc-opening';
      note.className = 'hc-opening';
      note.setAttribute('role', 'status');
      note.innerHTML = '<span class="hc-opening-dot"></span><span>Opening the opportunity…</span>';
      document.getElementById('hc-account')?.prepend(note);
      early.get(`/api/cc/accounts/${encodeURIComponent(openId)}`)?.then((d) => {
        if (opening && d?.account?.name) note.lastElementChild.textContent = `Opening ${d.account.name}…`;
        // Remembered from another team (saved before the team was remembered with it): opened in its own team at once.
        const own = d?.account?.teamId;
        if (own && own !== team && !params.get('team') && teams.some((t) => t.id === own)) {
          try {
            localStorage.setItem(TEAM_KEY, own);
          } catch {}
          location.replace(`/calculator?team=${encodeURIComponent(own)}&account=${encodeURIComponent(openId)}`);
        }
      }, () => openingDone());
      setTimeout(openingDone, 15000);
    }
  }
  // The organisation's branding (Settings → Branding): the name, the logo, the accent, the menu, and whether people
  // may choose their own look.
  const brand = cfg.branding ?? {};
  const own = brand.letChoose !== false;
  const look = { mode: (own && cfg.prefs?.mode) || cfg.theme?.mode || 'light', accent: (own && cfg.prefs?.accent) || cfg.theme?.accent || 'aurora' };
  applyTheme(look.mode, look.accent);
  applyOps(cfg.prefs?.ops);
  look.ops = cfg.prefs?.ops ?? 'green';
  {
    const rootEl = document.documentElement;
    rootEl.dataset.menu = brand.menu === 'top' ? 'top' : 'left';
    rootEl.dataset.ownLook = own ? 'yes' : 'no';
    if (/^#[0-9a-f]{6}$/i.test(brand.accent ?? '')) {
      rootEl.style.setProperty('--cyan', brand.accent);
      rootEl.style.setProperty('--violet', `color-mix(in srgb, ${brand.accent} 70%, #7c3aed)`);
      rootEl.style.setProperty('--grad', `linear-gradient(120deg, ${brand.accent} 0%, color-mix(in srgb, ${brand.accent} 60%, #6366f1) 55%, color-mix(in srgb, ${brand.accent} 40%, #a855f7) 100%)`);
    }
    if (brand.appName) $('cc-app-name').textContent = brand.appName;
    if (brand.tagline !== undefined) $('cc-tagline').textContent = brand.tagline || 'Command Center';
    if (brand.logo) {
      const img = document.createElement('img');
      img.src = brand.logo;
      img.alt = '';
      $('cc-logo').replaceChildren(img);
      $('cc-logo').classList.add('img');
      // The default logo is Tejas: pointed at, it shows itself, larger, with its line.
      if (String(brand.logo).includes('v=default')) {
        const line = 'Tejas \u2014 built for speed, engineered for dominance. Every projection here is a sortie in Checkmarx\u2019s growth: one customer, one codebase, one credit at a time.';
        const card = document.createElement('span');
        card.className = 'tejas-card';
        card.setAttribute('role', 'tooltip');
        const big = document.createElement('img');
        big.src = brand.logo;
        big.alt = '';
        const words = document.createElement('span');
        words.textContent = line;
        card.append(big, words);
        $('cc-logo').append(card);
        $('cc-logo').classList.add('tejas');
        $('cc-logo').setAttribute('aria-label', line);
      }
    }
    if (brand.icon) document.getElementById('favicon')?.setAttribute('href', brand.icon);
    document.title = `Calculator · ${brand.appName ?? 'FTR Credits'}`;
  }
  renderMenu();

  // ---- The command center's menu, as on every dashboard page --------------------------------------
  function renderMenu() {
    const ICONS = {
      help: '<path d="M4 5h16v11H8l-4 4z"/><path d="M9 9h6"/><path d="M9 12h4"/>',
      ext: '<path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/>',
      engine: '<rect x="7" y="7" width="10" height="10" rx="2"/><path d="M10 3v4M14 3v4M10 17v4M14 17v4M3 10h4M3 14h4M17 10h4M17 14h4"/>',
      overview: '<path d="M3 13h8V3H3zM13 21h8V11h-8zM3 21h8v-6H3zM13 3v6h8V3z"/>',
      accounts: '<path d="M3 7h18M3 12h18M3 17h12"/>',
      calc: '<rect x="5" y="3" width="14" height="18" rx="2"/><path d="M8 7h8M8 11h2M12 11h2M16 11h0M8 15h2M12 15h2M8 18h2M12 18h4"/>',
      people: '<circle cx="9" cy="8" r="3.2"/><path d="M3 20c.8-3.5 3.2-5.5 6-5.5s5.2 2 6 5.5"/><circle cx="17" cy="9" r="2.5"/><path d="M16.5 14.5c2.4.2 4 1.9 4.5 4.5"/>',
      teams: '<circle cx="12" cy="5" r="2.5"/><circle cx="5" cy="19" r="2.5"/><circle cx="19" cy="19" r="2.5"/><path d="M12 7.5v4M12 11.5 5 16.5M12 11.5l7 5"/>',
      admin: '<circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M4.2 4.2l2.1 2.1M17.7 17.7l2.1 2.1M2 12h3M19 12h3M4.2 19.8l2.1-2.1M17.7 6.3l2.1-2.1"/>',
      audit: '<path d="M9 5H7a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-2"/><rect x="9" y="3" width="6" height="4" rx="1"/><path d="M9 12h6M9 16h4"/>',
      pulse: '<path d="M3 12h4l2-6 4 12 2-6h6"/>',
      guide: '<circle cx="12" cy="12" r="9"/><path d="M9.5 9a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .9-1 1.6V14M12 17.5h0"/>',
    };
    const can = (p) => perms.has(p);
    const link = (href, ic, label, show = true, on = false) => (show ? `<a href="${href}"${on ? ' class="on" aria-current="page"' : ''}><svg viewBox="0 0 24 24" aria-hidden="true">${ICONS[ic]}</svg><span>${label}</span></a>` : '');
    const settings = ADMIN_PERMS.some(can);
    const admin = can('users.manage') || can('teams.manage') || settings || can('audit.view');
    // The same menu as the dashboard: Overview, Accounts, Calculator; everything else under Settings.
    $('cc-nav').innerHTML = `${link('/#/overview', 'overview', 'Overview', can('dashboard.view'))}
      ${link('/#/accounts', 'accounts', 'Opportunities', can('dashboard.view'))}
      ${link('/calculator', 'calc', 'Calculator', true, true)}
      ${link('/#/people', 'admin', 'Settings')}`;
    $('cc-guide-nav').innerHTML = `${cfg.linked?.kendra ? link('/link/kendra?to=%2F', 'ext', 'Kendra').replace('<a ', '<a target="_blank" rel="noopener" title="Kendra, the POV command center, signed in as you" ') : ''}${link('/#/guide', 'guide', 'Quick guide')}${link('/#/help', 'help', 'Get help')}`;
    const name = cfg.user?.name ?? '';
    $('cc-avatar').textContent = name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('') || '?';
    $('cc-name').textContent = name;
    $('cc-role').textContent = `${cfg.roleName ?? ''}${cfg.teamName ? ` · ${cfg.teamName}` : ''}`;
    $('cc-ver').textContent = cfg.versionLabel ?? '';
    if ($('cc-stage')) $('cc-stage').hidden = cfg.stage !== 'staging';
    // The DEFCON strip of the Command Center theme (shown only in it).
    $('cc-ops').innerHTML = `<span class="ops-dot"></span><b>DEFCON 5</b><span>All systems nominal</span><span class="ops-sep">\u2502</span><span>${location.protocol === 'https:' ? 'Secure link \u00b7 TLS' : 'Link open'}</span><span class="ops-sep">\u2502</span><span>Operator: ${esc(name)} \u00b7 ${esc(cfg.roleName ?? '')}</span><span class="ops-grow"></span><span id="cc-ops-clock"></span><span class="ops-sep">\u2502</span><span>${esc(cfg.versionLabel ?? '')}</span>`;
    const clock = () => {
      const el = document.getElementById('cc-ops-clock');
      if (el) el.textContent = `${new Date().toISOString().slice(11, 19)} UTC`;
    };
    clock();
    setInterval(clock, 1000);
    if (perms.has('system.update')) Object.assign($('cc-ver'), { href: '/#/admin/updates', title: 'Versions and updates' });
  }

  // A Checkmarx One read on the server, as the dashboard's menu shows it: for another account than the one open.
  async function watchWork() {
    let w;
    try {
      w = await server('/api/cc/work');
    } catch {
      return setTimeout(watchWork, 30_000);
    }
    const el = $('cc-work');
    const r = w.read;
    const name = r?.account?.name ?? 'an opportunity';
    el.href = r?.account ? `/calculator?team=${encodeURIComponent(r.account.teamId)}&account=${encodeURIComponent(r.account.id)}` : '/calculator';
    el.hidden = true;
    if (r?.state === 'running') {
      const pct = r.total ? Math.min(100, Math.round((r.done / r.total) * 100)) : 0;
      el.className = 'cc-work running';
      el.innerHTML = `<span class="hc-orbit"><i></i><i></i><i></i></span><span><b>Reading Checkmarx One</b><small>${esc(name)} · ${r.total ? `${num(r.done)} of ${num(r.total)}` : 'starting'}</small><span class="bar"><i></i></span></span>`;
      el.querySelector('.bar i').style.width = `${pct}%`;
      el.hidden = false;
    } else if (r?.state === 'done' && !r.applied) {
      el.className = 'cc-work done';
      el.innerHTML = `<span class="tick">✓</span><span><b>Data for ${esc(name)} is ready</b><small>Open it to generate the report →</small></span>`;
      el.hidden = false;
    } else if ((r?.state === 'failed' && !r.applied) || r?.state === 'interrupted') {
      el.className = 'cc-work failed';
      el.innerHTML = `<span class="tick">!</span><span><b>The read for ${esc(name)} stopped</b><small>${esc(r.error ?? 'Open it and read again')}</small></span>`;
      el.hidden = false;
    }
    setTimeout(watchWork, r?.state === 'running' ? 2500 : 30_000);
  }

  // ---- Requests to the server ----------------------------------------------------------------------
  async function server(path, { method = 'GET', body, headers = {} } = {}) {
    // Asked for early: that answer, not another round trip. While the page is opening (its first seconds) the same
    // question asked twice gets the same answer; after that, and after anything is changed, it is asked afresh.
    if (method !== 'GET') early.clear();
    else if (early.has(path)) {
      const p = early.get(path);
      if (Date.now() - earlyAt > EARLY_MS) early.delete(path);
      // Each asker gets a copy of its own: what one does with the answer never shows in another's.
      return p.then((answer) => structuredClone(answer));
    }
    let response;
    try {
      response = await fetch(path, { method, credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': cfg.csrf ?? '', 'X-Team': team, ...headers }, ...(body !== undefined ? { body: typeof body === 'string' ? body : JSON.stringify(body) } : {}) });
    } catch {
      throw fail(503, 'The command center cannot be reached: check your connection and try again.');
    }
    if (response.status === 401) {
      location.href = `/#/login?next=${encodeURIComponent(location.pathname + location.search)}`;
      throw fail(401, 'Signed out.');
    }
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw fail(response.status, data.error || `The server answered ${response.status}.`);
    return data;
  }

  // The calculator's own requests (/api/projections…), with the account opened followed for the account bar.
  let newByClick = false;
  let pendingSf = '';
  let openCustomer = null;
  let calculator = null;
  const RESERVED = new Set(['reports', 'read', 'series', 'git', 'report-runtime', 'standalone', 'fusion']);
  const api = async (path, options = {}) => {
    const { method = 'GET' } = options;
    const url = new URL(path, location.origin);
    // A customer made on the first visit in the calculator’s own name is not an account here: only "New" makes one.
    if (method === 'POST' && url.pathname === '/api/projections') {
      // Nothing to say: the page already asks for the customer's name.
      if (!newByClick) throw fail(409, '');
      newByClick = false;
      // An account is made only with its Salesforce link: the one typed next to the name goes with it.
      let made = {};
      try {
        made = JSON.parse(options.body || '{}');
      } catch {}
      options = { ...options, body: JSON.stringify({ ...made, salesforceUrl: pendingSf }) };
    }
    const work = workOf(method, url.pathname);
    if (work) busy.start(work);
    let answer;
    try {
      answer = await server(url.pathname + url.search, { method, body: options.body, headers: account ? { 'X-Account': account.id } : {} });
    } catch (error) {
      if (method === 'POST' && url.pathname === '/api/projections/reports') busy.report(false);
      throw error;
    } finally {
      if (work) busy.end(work);
    }
    if (url.pathname === '/api/projections/reports' && method === 'GET') {
      for (const r of answer?.reports ?? []) sharedOf.set(r.id, { sharedAt: r.sharedAt ?? null, with: r.sharedWith ?? [] });
      setTimeout(decorateReports, 0);
    }
    if (url.pathname === '/api/projections/read') busy.read(answer);
    if (url.pathname === '/api/projections/git/count') busy.git(answer);
    if (answer?.customer && (method === 'GET' || method === 'POST') && url.pathname.startsWith('/api/projections')) openCustomer = answer.customer;
    if (method === 'PUT' && answer?.customer) openCustomer = { ...openCustomer, ...answer.customer };
    const m = url.pathname.match(/^\/api\/projections\/([^/]+)$/);
    if (m && !RESERVED.has(m[1])) {
      if (method === 'GET') showAccount(decodeURIComponent(m[1]));
      if (method === 'DELETE') showAccount(null);
      if (method === 'PUT') refreshAccountSoon();
      if (method === 'PUT' && accountPending) setTimeout(() => account && showAccount(account.id), 1200);
    }
    if (method === 'POST' && url.pathname === '/api/projections' && answer.customer) showAccount(answer.customer.id);
    if (url.pathname === '/api/projections/reports' && method === 'POST') {
      refreshAccountSoon();
      busy.report(true, answer?.report?.totalCredits, answer?.report);
    }
    return answer;
  };
  document.addEventListener('click', (event) => {
    if (event.target.closest?.('#calc-new')) newByClick = true;
  }, true);

  // ---- Generated reports: whether each was shared with the customer, marked right there ----------------------------
  const sharedOf = new Map();
  function decorateReports() {
    const body = document.getElementById('calc-reports');
    if (!body) return;
    const head = body.closest('table')?.querySelector('thead tr');
    if (head && !head.querySelector('.hc-shared-h')) {
      const th = document.createElement('th');
      th.className = 'hc-shared-h';
      th.textContent = 'Shared';
      th.title = 'Shared with the customer';
      head.insertBefore(th, head.lastElementChild);
    }
    for (const tr of body.querySelectorAll('tr[data-report]')) {
      let cell = tr.querySelector('.hc-shared-cell');
      if (!cell) {
        cell = document.createElement('td');
        cell.className = 'hc-shared-cell';
        tr.insertBefore(cell, tr.lastElementChild);
      }
      const s = sharedOf.get(tr.dataset.report);
      const can = perms.has('reports.share') || (account?.ownerId && account.ownerId === cfg.user?.id);
      cell.innerHTML = s?.sharedAt
        ? `<span class="hc-pill ok" title="${esc((s.with ?? []).join(', '))}">✓ ${esc(new Date(s.sharedAt).toLocaleDateString(undefined, { day: 'numeric', month: 'short' }))}${s.with?.length ? ` · ${esc(s.with[0])}${s.with.length > 1 ? ` +${s.with.length - 1}` : ''}` : ''}</span>${can ? ' <button type="button" class="link" data-unshare>Undo</button>' : ''}`
        : can ? '<button type="button" class="secondary sm" data-mark-shared title="Mark this report shared with the customer">Mark</button>' : '<span class="hc-pill">Not yet</span>';
    }
  }
  document.addEventListener('click', async (event) => {
    const b = event.target.closest?.('#calc-reports [data-mark-shared], #calc-reports [data-unshare]');
    if (!b) return;
    const id = b.closest('tr[data-report]')?.dataset.report;
    if (!id) return;
    const sharing = b.hasAttribute('data-mark-shared');
    if (sharing && !b.closest('.hc-share-in')) {
      // With whom, typed in the cell itself.
      const cell = b.closest('td');
      cell.innerHTML = '<span class="hc-share-in"><input type="text" inputmode="email" autocomplete="off" spellcheck="false" placeholder="name@customer.com" aria-label="Email address of whom it was shared with" /><button type="button" class="secondary sm" data-mark-shared>✓</button><button type="button" class="link" data-share-cancel>✕</button></span>';
      const input = cell.querySelector('input');
      input.focus();
      input.onkeydown = (e) => (e.key === 'Enter' ? (e.preventDefault(), cell.querySelector('[data-mark-shared]').click()) : e.key === 'Escape' && decorateReports());
      cell.querySelector('[data-share-cancel]').onclick = () => decorateReports();
      return;
    }
    const who = sharing ? emailList(b.closest('td').querySelector('input')?.value) : [];
    if (sharing && !who) {
      const input = b.closest('td').querySelector('input');
      input.setCustomValidity('Type the email address of whom it was shared with.');
      input.reportValidity();
      input.oninput = () => input.setCustomValidity('');
      return;
    }
    try {
      await server(`/api/cc/reports/${encodeURIComponent(id)}/shared`, { method: 'POST', body: sharing ? { shared: true, sharedWith: who.join(', ') } : { shared: false } });
      sharedOf.set(id, { sharedAt: sharing ? new Date().toISOString() : null, with: who });
      decorateReports();
      refreshAccountSoon();
      toast(sharing ? `Marked shared with ${who.join(', ')}.` : 'No longer marked shared.', 'ok');
    } catch (error) {
      toast(error.message, 'bad');
    }
  });
  {
    const body = document.getElementById('calc-reports');
    if (body) new MutationObserver(() => decorateReports()).observe(body, { childList: true });
  }

  // ---- Calculating: what is being worked out, always shown, with its progress ------------------------------------------------
  const WORK = { 'POST /api/projections/read': 'Reading Checkmarx One', 'POST /api/projections/series': 'Calculating the projection', 'POST /api/projections/reports': 'Generating the report', 'POST /api/projections/git/count': 'Counting code from git', 'POST /api/projections/git/repositories': 'Listing repositories', 'POST /api/projections/git/organizations': 'Finding organisations', 'PUT /api/projections': 'Saving' };
  function workOf(method, pathname) {
    if (method === 'PUT' && pathname.startsWith('/api/projections/')) return WORK['PUT /api/projections'];
    return WORK[`${method} ${pathname}`] ?? '';
  }
  const busy = (() => {
    const live = new Map();
    let reading = null;
    let counting = null;
    let shownAt = 0;
    let overlay = null;
    const pill = () => document.getElementById('hc-work');
    const render = () => {
      const el = pill();
      if (!el) return;
      const labels = [...live.keys()];
      const job = reading ?? counting;
      if (!labels.length && !job) {
        el.hidden = true;
        return;
      }
      const label = job ? job.label : labels[labels.length - 1];
      const pct = job?.total ? Math.min(100, Math.round((job.done / job.total) * 100)) : null;
      el.hidden = false;
      el.innerHTML = `<span class="hc-orbit"><i></i><i></i></span><b>${esc(label)}…</b>${job?.detail ? `<span>${esc(job.detail)}</span>` : ''}${pct !== null ? `<span class="hc-bar"><i></i></span><span>${pct}%</span>` : ''}${reading ? '<span class="hc-away">Runs on the server: you can leave this page and come back.</span>' : ''}`;
      if (pct !== null) el.querySelector('.hc-bar i').style.width = `${pct}%`;
    };
    const showOverlay = () => {
      shownAt = Date.now();
      overlay = document.createElement('div');
      // A card in the corner, not a wall: everything stays usable while the report is made.
      overlay.className = 'hc-overlay hc-corner';
      overlay.innerHTML = `<div class="hc-card"><div class="hc-orbit big"><i></i><i></i><i></i></div><h2>Generating the projection report</h2><p class="hc-sub">Keep working: it is saved to the opportunity's reports when ready.</p><ol class="hc-steps"><li class="on">Collecting the figures</li><li>Working out the credits and bundles</li><li>Writing the report</li></ol><p class="hc-note"></p></div>`;
      document.body.append(overlay);
      const steps = overlay.querySelectorAll('.hc-steps li');
      [350, 750].forEach((ms, i) => setTimeout(() => steps[i + 1]?.classList.add('on'), ms));
    };
    const hideOverlay = (ok, text, report = null) => {
      if (!overlay) return;
      const o = overlay;
      overlay = null;
      const wait = Math.max(0, 1100 - (Date.now() - shownAt));
      setTimeout(() => {
        o.querySelector('.hc-card').classList.add(ok ? 'done' : 'failed');
        o.querySelector('h2').textContent = ok ? 'Report ready' : 'Not generated';
        const sub = o.querySelector('.hc-sub');
        if (sub) sub.textContent = ok ? 'Saved to the opportunity’s reports.' : '';
        o.querySelector('.hc-note').textContent = text ?? '';
        o.querySelectorAll('.hc-steps li').forEach((li) => li.classList.add('on'));
        // Right here, as it is made: was it shared with the customer, and is it the one that stands for the account?
        if (ok && report?.id && (perms.has('reports.share') || account?.ownerId === cfg.user?.id) && !meeting) return shareChoice(o, report);
        setTimeout(() => o.remove(), ok ? 1300 : 3500);
      }, wait);
    };
    const shareChoice = (o, report) => {
      const box = document.createElement('div');
      box.className = 'hc-share';
      box.innerHTML = `<p class="hc-share-q">Shared with the customer?</p>
        <input type="text" id="hc-share-note" inputmode="email" autocomplete="off" spellcheck="false" placeholder="Shared with: name@customer.com (more with a comma)" aria-label="Email address of whom it was shared with" />
        <label class="hc-share-primary"><input type="checkbox" id="hc-share-primary" checked /> Make it the opportunity’s primary report</label>
        <div class="hc-share-acts"><button type="button" class="primary" data-share="yes">✓ Shared with the customer</button><button type="button" class="ghost" data-share="no">Not yet</button></div>
        <p class="hc-share-hint">Not yet? Mark it later in <b>Generated reports</b> or on the opportunity page.</p>`;
      o.querySelector('.hc-card').append(box);
      o.classList.add('asking');
      box.querySelector('#hc-share-note').focus();
      box.addEventListener('click', async (event) => {
        const b = event.target.closest('[data-share]');
        if (!b) return;
        const who = emailList(box.querySelector('#hc-share-note').value);
        if (b.dataset.share === 'yes' && !who) {
          const input = box.querySelector('#hc-share-note');
          input.setCustomValidity('Type the email address of whom it was shared with.');
          input.reportValidity();
          input.oninput = () => input.setCustomValidity('');
          return;
        }
        box.querySelectorAll('button').forEach((x) => (x.disabled = true));
        try {
          if (box.querySelector('#hc-share-primary').checked) await server(`/api/cc/reports/${encodeURIComponent(report.id)}/primary`, { method: 'POST', body: { primary: true } });
          if (b.dataset.share === 'yes') {
            await server(`/api/cc/reports/${encodeURIComponent(report.id)}/shared`, { method: 'POST', body: { shared: true, sharedWith: who.join(', ') } });
            sharedOf.set(report.id, { sharedAt: new Date().toISOString(), with: who });
            toast(`Marked shared with ${who.join(', ')}.`, 'ok');
          }
          decorateReports();
          refreshAccountSoon();
        } catch (error) {
          toast(error.message, 'bad');
        }
        o.remove();
      });
    };
    return {
      start(label) {
        live.set(label, (live.get(label) ?? 0) + 1);
        if (label === WORK['POST /api/projections/reports']) showOverlay();
        render();
      },
      end(label) {
        const n = (live.get(label) ?? 1) - 1;
        if (n > 0) live.set(label, n);
        else live.delete(label);
        render();
      },
      read(job) {
        reading = job?.state === 'running' ? { label: 'Reading Checkmarx One', done: job.done ?? 0, total: job.total ?? 0, detail: job.step === 'projects' ? `${job.done ?? 0} of ${job.total || '…'} projects` : job.step ? `${job.step}: ${job.done ?? 0} of ${job.total || '…'}` : '' } : null;
        render();
      },
      git(job) {
        const running = job && !['done', 'failed', 'stopped'].includes(job.state) && (job.rows ?? job.repositories)?.length;
        const rows = job?.rows ?? [];
        counting = running ? { label: 'Counting code from git', done: rows.filter((r) => r.state === 'done' || r.done).length, total: rows.length || (job.repositories?.length ?? 0) } : null;
        render();
      },
      report(ok, total, report) {
        hideOverlay(ok, ok && Number.isFinite(total) ? `${Math.round(total).toLocaleString()} credits` : '', report);
      },
    };
  })();

  /** The totals count up to their new value whenever the calculator changes them (its own writes are not changes). */
  function countUpOnChange(id) {
    const el = document.getElementById(id);
    if (!el) return;
    let last = NaN;
    let mine = '';
    let frame = 0;
    const parse = (t) => Number(String(t).replace(/[^0-9.-]/g, ''));
    new MutationObserver(() => {
      const text = el.textContent;
      if (text === mine) return;
      const to = parse(text);
      if (!/[0-9]/.test(text) || !Number.isFinite(to) || to === last) return;
      const from = Number.isFinite(last) ? last : 0;
      last = to;
      cancelAnimationFrame(frame);
      if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
      const start = performance.now();
      const step = (t) => {
        const k = Math.min(1, (t - start) / 650);
        mine = k < 1 ? text.replace(/[0-9][0-9,.]*/, Math.round(from + (to - from) * (1 - (1 - k) ** 3)).toLocaleString()) : text;
        if (el.textContent !== mine) el.textContent = mine;
        if (k < 1) frame = requestAnimationFrame(step);
        else {
          el.classList.add('hc-pop');
          setTimeout(() => el.classList.remove('hc-pop'), 500);
        }
      };
      frame = requestAnimationFrame(step);
    }).observe(el, { childList: true, characterData: true, subtree: true });
  }
  for (const id of ['calc-sum-total', 'calc-sum-tr', 'calc-sum-fusion', 'calc-sum-bundles']) countUpOnChange(id);

  // ---- The account bar ------------------------------------------------------------------------------
  let account = null;
  let reshowCx = null;
  let accountDraft = false;
  let accountPending = false;
  let refreshTimer = null;
  const refreshAccountSoon = () => {
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => account && showAccount(account.id), 400);
  };
  let showAsked = 0; // the last account asked for: an earlier answer arriving late changes nothing
  async function showAccount(id) {
    const bar = $('hc-account');
    // No account open: nothing of a projection on the page (it waits for a name).
    document.documentElement.toggleAttribute('data-no-account', !id);
    if (id) openingDone();
    if (!id) {
      showAsked += 1;
      account = null;
      bar.classList.remove('missing-sf');
      // A new account: its name and its Salesforce link, together.
      if (document.activeElement !== $('hc-sf')) $('hc-sf').value = '';
      $('hc-sf').disabled = $('hc-sf-save').disabled = false;
      $('hc-owner').disabled = true;
      $('hc-sf-open').hidden = true;
      $('hc-owner').innerHTML = '';
      $('hc-reports').innerHTML = '<span>Open or add an opportunity below.</span>';
      $('hc-impact').checked = false;
      $('hc-account').classList.toggle('impact-on', $('hc-impact').checked);
      $('hc-impact').disabled = true;
      $('hc-kept').textContent = '';
      $('hc-refresh').hidden = $('hc-forget').hidden = $('hc-upload-l').hidden = $('hc-prev-l').hidden = true;
      $('hc-currency').hidden = true;
      renderStatus();
      return;
    }
    try {
      const asked = ++showAsked;
      const { account: a, members, draft, pending } = await server(`/api/cc/accounts/${encodeURIComponent(id)}`);
      // Another account was opened while this one was on its way: the later one stands.
      if (asked !== showAsked) return;
      accountDraft = Boolean(draft);
      accountPending = Boolean(pending);
      const switched = account?.id !== a.id;
      account = a;
      if (switched && lastCx && typeof reshowCx === 'function') reshowCx();
      bar.classList.toggle('missing-sf', !a.salesforceUrl);
      if (document.activeElement !== $('hc-sf')) $('hc-sf').value = a.salesforceUrl ?? '';
      $('hc-sf').disabled = $('hc-sf-save').disabled = false;
      $('hc-sf-open').hidden = !a.salesforceUrl;
      if (a.salesforceUrl) $('hc-sf-open').href = a.salesforceUrl;
      $('hc-owner').innerHTML = (members.some((u) => u.id === a.ownerId) ? '' : '<option value="" selected disabled>Choose the Sales Engineer…</option>') + members.map((u) => `<option value="${esc(u.id)}"${u.id === a.ownerId ? ' selected' : ''}>${esc(u.name)}</option>`).join('');
      $('hc-owner').disabled = false;
      const p = a.primary;
      const parts = [];
      if (!a.salesforceUrl) parts.push('<span class="hc-pill bad">No Salesforce link: reports cannot be generated until it is given</span>');
      else parts.push(`<span class="hc-pill ok">${esc(a.salesforceKind === 'opportunity' ? 'Opportunity' : 'Account')} ${esc(a.salesforceId)}</span>`);
      parts.push(`<span><b>${num(a.reportCount)}</b> report${a.reportCount === 1 ? '' : 's'}, <b>${num(a.sharedCount)}</b> shared with the customer</span>`);
      if (p) parts.push(`<span>${p.how === 'marked' ? 'Primary' : 'Primary (latest, none marked)'}: <b>${num(p.totalCredits)}</b> credits · ${esc(fmtDateTime(p.createdAt))} by ${esc(p.createdBy)}</span>`);
      if (p) parts.push(`<span class="hc-sold">Sold <b>${num(a.sold)}</b> · still needed <b>${num(a.remaining)}</b></span>`);
      parts.push(`<a href="/#/accounts/${encodeURIComponent(a.id)}">Mark primary and shared, record sales →</a>`);
      $('hc-reports').innerHTML = parts.join('');
      $('hc-kept').innerHTML = a.cxone ? `<span class="hc-pill ok">Checkmarx One key kept · ${esc(a.cxone.tenant)}</span> ${a.cxone.lastReadAt ? `last read ${esc(fmtDateTime(a.cxone.lastReadAt))}` : `kept by ${esc(a.cxone.savedBy)} ${esc(fmtDateTime(a.cxone.savedAt))}`}` : '<span>No Checkmarx One key kept for this opportunity</span>';
      $('hc-refresh').hidden = !a.cxone;
      $('hc-forget').hidden = !a.cxone;
      $('hc-upload-l').hidden = false;
      $('hc-prev-l').hidden = !a.salesforceUrl;
      if (autoRefresh && a.cxone) {
        autoRefresh = false;
        refreshFromKept();
      }
      $('hc-impact').disabled = false;
      $('hc-impact').checked = Boolean(a.impactEnabled);
      $('hc-account').classList.toggle('impact-on', $('hc-impact').checked);
      $('hc-currency').hidden = !a.impactCurrencyConfirmed;
      $('hc-currency').textContent = `Currency: ${a.impactCurrency} · change`;
      if (impactShown !== Boolean(a.impactEnabled)) {
        impactShown = Boolean(a.impactEnabled);
        calculator?.refresh();
      }
      renderStatus();
    } catch (error) {
      if (error.status !== 401) $('hc-reports').textContent = error.message;
    }
  }
  // ---- Impact (beta): per account, off by default, the currency suggested and confirmed by the SE ----------------------
  let impactShown = false;
  async function chooseCurrency() {
    let hint = { currency: account?.impactCurrency || 'USD', why: '' };
    try {
      hint = await server(`/api/cc/accounts/${encodeURIComponent(account.id)}/currency?tz=${encodeURIComponent(Intl.DateTimeFormat().resolvedOptions().timeZone || '')}`);
    } catch {}
    const pick = account.impactCurrencyConfirmed ? account.impactCurrency : hint.currency;
    const options = [...document.querySelectorAll('#calc-imp-currency option')].map((o) => o.value);
    if (!options.includes(pick)) options.unshift(pick);
    $('hc-cur-select').innerHTML = options.map((c) => `<option value="${esc(c)}"${c === pick ? ' selected' : ''}>${esc(c)}</option>`).join('');
    $('hc-cur-why').textContent = account.impactCurrencyConfirmed ? `This opportunity's soft savings are in ${account.impactCurrency}. Change it if needed.` : `Suggested: ${hint.currency}, from ${hint.why}. Please confirm or choose another.`;
    $('hc-cur-ok').textContent = account.impactEnabled || account.impactCurrencyConfirmed ? 'Confirm' : 'Confirm and turn Impact on';
    const dlg = $('hc-cur-dialog');
    return new Promise((resolve) => {
      dlg.addEventListener('close', () => resolve(dlg.returnValue === 'ok' ? $('hc-cur-select').value : null), { once: true });
      dlg.showModal();
    });
  }
  async function setImpact(patch) {
    await server(`/api/cc/accounts/${encodeURIComponent(account.id)}`, { method: 'PUT', body: patch });
    await showAccount(account.id);
    // The calculator reloads the account, so its Impact tab has the currency now kept with it.
    await calculator.load();
  }
  $('hc-impact').addEventListener('change', async (event) => {
    if (!account) return;
    const on = event.target.checked;
    event.target.checked = !on;
    try {
      if (on && !account.impactCurrencyConfirmed) {
        const cur = await chooseCurrency();
        if (!cur) return;
        await setImpact({ impactCurrency: cur, impactEnabled: true });
      } else await setImpact({ impactEnabled: on });
      toast(on ? 'Impact is on for this account: set the minutes and the hourly rate on the Impact tab. Soft savings go into its reports.' : 'Impact is off for this account: its reports carry no savings.', 'ok', 8000);
      if (on) document.querySelector('[data-ptabs="calculator"] [data-pt="impact"]')?.click();
    } catch (error) {
      toast(error.message, 'bad');
    }
  });
  $('hc-currency').addEventListener('click', async () => {
    if (!account) return;
    const cur = await chooseCurrency();
    if (!cur) return;
    try {
      await setImpact({ impactCurrency: cur });
      toast(`Currency set to ${cur}.`, 'ok');
    } catch (error) {
      toast(error.message, 'bad');
    }
  });

  // ---- The status strip: the Checkmarx One connection and what this account's report will hold, always on top -----------
  let cxState = { connected: false, tenant: '' };
  function renderStatus() {
    const chip = (kind, text) => `<span class="hc-st ${kind}"><i></i>${esc(text)}</span>`;
    const cu = openCustomer && account && openCustomer.id === account.id ? openCustomer : null;
    const trSource = cu?.tr?.totals?.meta?.source ?? (cu?.hasTr ? 'data' : undefined);
    const fusionCx = cu?.fusion?.projects?.length ?? cu?.fusionProjects ?? 0;
    const fusionNew = cu?.fusionNew?.projects?.length ?? 0;
    // What was read from Checkmarx One can be taken out again (an account that holds a read that was not its own).
    if ($('hc-clear-cx')) $('hc-clear-cx').hidden = !account || !(trSource === 'cxone' || (cu?.fusion?.projects ?? []).some((p) => p.source !== 'manual'));
    // A new customer (Fusion only): code from Git or cloc-fusion, no Checkmarx One key, no backlog read or uploaded.
    // Triage & remediation is not part of the conversation, so it is not on the page.
    // So is an account opened with code counted and no Checkmarx One key kept, whichever source was last picked here.
    const src = document.documentElement.dataset.src;
    const counted = fusionNew > 0 && !account?.cxone;
    const fusionOnly = Boolean(account) && (src === 'git' || src === 'cloc' || counted) && !cxState.connected && !trSource && !fusionCx;
    document.documentElement.toggleAttribute('data-fusion-only', fusionOnly);
    if (fusionOnly && document.querySelector('[data-ptabs="calculator"] [data-pt="tr"].active')) document.querySelector('[data-ptabs="calculator"] [data-pt="fusion-git"]')?.click();
    const parts = [
      '<span class="hc-label">Status</span>',
      account ? `<span class="hc-st cust"><i></i><b>${esc(account.name)}</b></span>` : '',
      account && accountPending ? '<span class="hc-st draft" title="Kept for you alone: it becomes an opportunity once it has a projection (read Checkmarx One, upload the two exports or a report, or count code). Left with nothing for a day, it is discarded."><i></i>Not saved yet: bring in data to keep it</span>' : account && accountDraft ? '<span class="hc-st draft" title="Only you (its SE) and the Admins see this opportunity until a report is generated for it; then its team does."><i></i>Draft: only you and Admins see it</span>' : '',
      fusionOnly ? chip('ok', 'Fusion only · code from Git') : cxState.connected ? chip('ok', `Checkmarx One: connected · ${cxState.tenant}`) : chip('warn', 'Checkmarx One: not connected'),
    ];
    if (account) {
      if (!fusionOnly) parts.push(trSource === 'cxone' ? chip('ok', 'T&R: read from Checkmarx One') : trSource === 'upload' && cu?.tr?.totals?.meta?.layout === 'report' ? chip('ok', 'T&R: from an uploaded report') : trSource === 'upload' ? chip('ok', 'T&R: from the two exports') : trSource ? chip('ok', 'T&R: worked out') : chip('off', 'T&R: no data yet'));
      parts.push(fusionCx || fusionNew ? chip('ok', `Fusion: ${[fusionCx ? `${fusionCx} Checkmarx One projects` : '', fusionNew ? `${fusionNew} repositories (git / cloc-fusion)` : ''].filter(Boolean).join(' + ')}`) : chip('off', 'Fusion: none yet'));
      parts.push(account.salesforceUrl ? chip('ok', 'Salesforce: linked') : chip('bad', 'Salesforce: link missing'));
      if (!fusionOnly) parts.push(account.impactEnabled ? chip('ok', `Impact (beta): on · ${account.impactCurrency}`) : chip('off', 'Impact (beta): off'));
      parts.push(`<span class="hc-ready">${account.salesforceUrl ? (trSource || fusionCx || fusionNew ? 'Ready to generate' : 'Bring in data to generate') : 'Add the Salesforce link to generate'}</span>`);
    } else parts.push(chip('off', 'No opportunity open'));
    $('hc-status').innerHTML = parts.join('');
    foldSummary();
    gate();
    renderEstimate(cu, Boolean(trSource));
  }

  // ---- Triage & remediation estimate (beta): for an account whose code was only counted ---------------------------
  // Turned on by an Admin (Settings → Pricing → Vulnerability estimate). The SE picks the customer's industry and
  // whether a SAST tool was used before; the server answers with the estimate from all accounts and the industry's
  // standard, and keeps it with the account. In the report only when ticked here and allowed by the Admin.
  let estimateKept = { id: '', value: null }; // the open account's estimate, as last made here or read with the account
  const estimateOf = () => (account && estimateKept.id === account.id ? estimateKept.value : null);
  /**
   * The estimate counted in the credits total (beta, where an Admin turned it on): the industry's standard once the
   * customer's industry is chosen and has one, else the figure from all accounts; typical, or high for code no SAST
   * tool has looked at. Only for code not scanned: the calculator asks for it only then.
   */
  const estimateInTotal = () => {
    if (!cfg.estimate?.total) return null;
    const e = estimateOf();
    const pick = e?.standard ?? e?.own ?? null;
    if (!pick) return null;
    const q = e.quote === 'high' ? 'high' : 'typical';
    const credits = Math.round(Number(pick[q]?.credits) || 0);
    return credits > 0 ? { credits, from: e.standard ? 'industry' : 'accounts', industry: e.standard ? e.industry : '', quote: q, months: e.months, at: e.at } : null;
  };
  let estimating = '';
  function renderEstimate(cu, hasBacklog) {
    const on = Boolean(cfg.estimate?.calculator) && Boolean(account) && Boolean(cu) && (cu.fusionNew?.projects?.length ?? 0) > 0 && !hasBacklog;
    let box = $('hc-estimate');
    if (!on) return void box?.remove();
    if (estimateKept.id !== account.id) estimateKept = { id: account.id, value: cu.estimate ?? null };
    const host = document.querySelector('[data-ptpanel="calculator:fusion-git"]');
    if (!host) return;
    if (!box) {
      box = document.createElement('section');
      box.id = 'hc-estimate';
      box.className = 'panel hc-estimate';
      (host.querySelector('.calc-fh') ?? host.firstElementChild)?.after(box);
    }
    const e = estimateOf();
    // Drawn again only when what it shows changed (it sits on a tab that is redrawn often, and holds two pickers).
    // Counted in the total and none made yet: made at once from all accounts (the industry can be chosen after).
    if (cfg.estimate?.total && !e && estimating !== account.id) {
      estimating = account.id;
      server('/api/projections/estimate', { method: 'POST', body: { accountId: account.id, auto: true } }).then(({ estimate }) => {
        if (estimateKept.id !== account.id) return;
        estimateKept = { id: account.id, value: estimate };
        renderEstimate(openCustomer, false);
        calculator?.summary?.();
      }, () => {});
    }
    const key = JSON.stringify([account.id, e?.at ?? '', e?.include ?? false, cfg.estimate?.report ?? false, cfg.estimate?.total ?? false]);
    if (box.dataset.key === key) return;
    box.dataset.key = key;
    const industry = e?.industry ?? account.industry ?? '';
    const q = e?.quote === 'high' ? 'high' : 'typical';
    const span = (lo, hi) => (lo === hi ? '—' : `${num(lo)} to ${num(hi)}`);
    const row = (label, x) => (x ? `<tr><td>${label}</td><td class="num">${span(x.low.total, x.high.total)}</td><td class="num"><b>${num(x[q].total)}</b></td><td class="num">${num(x[q].newMonthly)}</td><td class="num">${span(x.low.credits, x.high.credits)}</td><td class="num"><b>${num(x[q].credits)}</b></td></tr>` : '');
    const c = e?.code;
    box.innerHTML = `<div class="calc-section-head"><h2>Triage &amp; remediation estimate <i class="hc-beta">beta</i></h2><span class="hint">What a first scan is likely to report, for code that has only been counted. A range from comparable opportunities, not a scan: ${cfg.estimate?.total ? '<b>counted in the credits required</b> (set by an Admin), marked as estimated.' : 'it is not part of the credits required.'}</span></div>
      <form class="hc-est-form" id="hc-est-form" autocomplete="off">
        <label class="field"><span>The customer’s industry</span><select id="hc-est-industry"${cfg.estimate?.total ? '' : ' required'}><option value="">${cfg.estimate?.total ? 'Not chosen: all opportunities' : 'Choose…'}</option>${(cfg.estimate?.industries ?? []).map((n) => `<option${n === industry ? ' selected' : ''}>${esc(n)}</option>`).join('')}</select></label>
        <label class="field"><span>Have they used a SAST tool before?</span><select id="hc-est-prior"><option value="yes"${e?.priorSast === false ? '' : ' selected'}>Yes: the typical figure</option><option value="no"${e?.priorSast === false ? ' selected' : ''}>No: the high figure</option></select></label>
        ${cfg.estimate?.report ? `<label class="hc-check"><input type="checkbox" id="hc-est-include" ${e?.include ? 'checked' : ''} /> Put it in the report, as a section of its own marked as an estimate</label>` : ''}
        <button type="submit" class="primary sm">${e ? 'Estimate again' : 'Estimate'}</button>${e ? '<button type="button" class="ghost sm" id="hc-est-remove">Remove</button>' : ''}
        <span class="status" id="hc-est-status" aria-live="polite"></span>
      </form>
      ${e ? `<p class="hint">${num(c.lines)} lines of code · ${num(c.repositories)} repositories${c.commits ? ` · ${num(c.commits)} commits a year` : ''}${c.developers ? ` · ${num(c.developers)} developers in the last 90 days` : ''}${c.activeShare === null || c.activeShare === undefined ? '' : ` · ${num(c.activeShare * 100)}% of the code still being changed (the findings still to come are counted on that part)`}. Over ${num(e.months)} months${e.frozenAt ? `, at figures frozen ${esc(fmtDateTime(e.frozenAt))}` : ''}.</p>
      <div class="table-wrap"><table class="data-table hc-est-table"><thead><tr><th>Estimated from</th><th class="num">Open findings, range</th><th class="num">Open findings</th><th class="num">New a month</th><th class="num">Credits, range</th><th class="num">T&amp;R credits</th></tr></thead><tbody>
        ${row(`All opportunities${e.own ? ` (${num(e.own.accounts)})` : ''}`, e.own)}${e.own ? '' : '<tr><td>All opportunities</td><td colspan="5" class="hint">Too few opportunities yet to estimate from.</td></tr>'}
        ${row(`Industry standard: ${esc(e.industry)}`, e.standard)}${e.standard ? '' : `<tr><td>Industry standard${e.industry ? `: ${esc(e.industry)}` : ''}</td><td colspan="5" class="hint">${e.industry ? 'None yet for this industry: an Admin can set one.' : 'Choose the customer’s industry above to compare with its standard.'}</td></tr>`}
      </tbody></table></div>
      <p class="hint">The figure in bold is the ${q === 'high' ? 'high end of the range (no SAST tool before)' : 'typical one'}. ${estimateInTotal() ? `<b>${num(estimateInTotal().credits)} credits count in the total</b>, from ${estimateInTotal().from === 'industry' ? `the standard for ${esc(estimateInTotal().industry)}` : 'all opportunities'}. ` : ''}${e.include ? 'It is in the report, in a section of its own.' : cfg.estimate?.report ? 'Its section is not in the report.' : ''} Made ${esc(fmtDateTime(e.at))} by ${esc(e.by)}.</p>` : ''}`;
    const send = async (body, said) => {
      $('hc-est-status').textContent = 'Working it out…';
      try {
        const { estimate } = await server('/api/projections/estimate', { method: 'POST', body: { accountId: account.id, ...body } });
        estimateKept = { id: account.id, value: estimate };
        if (estimate?.industry) account.industry = estimate.industry;
        toast(said, 'ok');
        renderEstimate(openCustomer, false);
        calculator?.summary?.();
      } catch (error) {
        $('hc-est-status').textContent = error.message;
      }
    };
    $('hc-est-form').addEventListener('submit', (event) => {
      event.preventDefault();
      send({ industry: $('hc-est-industry').value, priorSast: $('hc-est-prior').value !== 'no', include: Boolean($('hc-est-include')?.checked) }, 'Estimated, and kept with the opportunity.');
    });
    $('hc-est-remove')?.addEventListener('click', () => send({ remove: true }, 'The estimate is removed.'));
    // Counted in the total: choosing the industry makes it so at once (its standard replaces the figure from all accounts).
    if (cfg.estimate?.total) $('hc-est-industry').addEventListener('change', () => $('hc-est-industry').value && send({ industry: $('hc-est-industry').value, priorSast: $('hc-est-prior').value !== 'no', include: Boolean($('hc-est-include')?.checked) }, `Industry: ${$('hc-est-industry').value}. The total uses its standard where there is one.`));
    // Ticking or unticking the report makes it so at once (the estimate itself stays as it was made).
    $('hc-est-include')?.addEventListener('change', () => e && send({ industry: $('hc-est-industry').value || e.industry, priorSast: $('hc-est-prior').value !== 'no', include: $('hc-est-include').checked }, $('hc-est-include').checked ? 'In the report from now on.' : 'Out of the report.'));
  }
  // Generating a report: the status above it, in view, so what the report is built from is plain.
  document.addEventListener('click', (event) => {
    if (!event.target.closest?.('#calc-generate, #calc-pdf')) return;
    renderStatus();
    const strip = $('hc-status');
    strip.classList.remove('flash');
    void strip.offsetWidth;
    strip.classList.add('flash');
  }, true);

  // ---- Refresh from the kept key, and the customer's own version of a report ------------------------------------------
  let autoRefresh = params.get('refresh') === '1';
  async function refreshFromKept() {
    if (!account?.cxone) return;
    setStatus('sa-connect-status', `Connecting with the key kept for ${account.name}…`, 'muted');
    try {
      const state = await server(`/api/cc/accounts/${encodeURIComponent(account.id)}/cxone/connect`, { method: 'POST', body: {} });
      showState(state);
      toast(`Connected to ${state.tenant}: reading it again for ${account.name}. You can leave this page; it carries on.`, 'ok', 8000);
      // The calculator's own Read: the projection worked out again from what the tenant holds today.
      setTimeout(() => document.getElementById('calc-read')?.click(), 300);
    } catch (error) {
      setStatus('sa-connect-status', error.message, 'error');
      toast(error.message, 'bad', 9000);
    }
  }
  $('hc-refresh').addEventListener('click', refreshFromKept);
  $('hc-clear-cx').addEventListener('click', async () => {
    if (!account || !await sure(`Take everything read from Checkmarx One out of ${account.name}? Its backlog, its trend and the projects read go; reports already made, projects typed by hand and code counted from git or cloc-fusion stay. This cannot be undone.`)) return;
    try {
      const done = await server(`/api/cc/accounts/${encodeURIComponent(account.id)}/cxone/clear`, { method: 'POST', body: {} });
      toast(`${num(done.projects)} projects and ${done.backlog ? 'the backlog' : 'no backlog'} read from Checkmarx One are out of ${account.name}.`, 'ok');
      setTimeout(() => location.reload(), 900);
    } catch (error) {
      toast(error.message, 'bad', 9000);
    }
  });
  $('hc-forget').addEventListener('click', async () => {
    if (!account || !await sure(`Forget the Checkmarx One key kept for ${account.name}? Refreshing then needs it pasted again.`)) return;
    try {
      await server(`/api/cc/accounts/${encodeURIComponent(account.id)}/cxone`, { method: 'DELETE' });
      showAccount(account.id);
    } catch (error) {
      toast(error.message, 'bad');
    }
  });
  // A report generated before (a quote already given): checked, shown, then kept with its own date.
  $('hc-prev').addEventListener('change', async (event) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file || !account) return;
    const html = await file.text();
    let preview;
    try {
      preview = await server(`/api/cc/accounts/${encodeURIComponent(account.id)}/previous-report`, { method: 'POST', body: { html, dryRun: true } });
    } catch (error) {
      return toast(error.message, 'bad', 9000);
    }
    const dlg = document.createElement('dialog');
    dlg.className = 'hc-dialog hc-wide';
    dlg.innerHTML = `<form method="dialog"><h2>A previous report for ${esc(account.name)}</h2>
      <dl class="hc-prev-facts"><dt>Made for</dt><dd>${esc(preview.customer || '—')}${preview.sameName ? '' : ' <b class="hc-req">not this opportunity’s name</b>'}</dd><dt>Made on</dt><dd>${esc(preview.madeAt ? fmtDateTime(preview.madeAt) : 'unknown')}</dd><dt>Credits</dt><dd><b>${num(preview.total)}</b></dd></dl>
      <label class="field"><span>Shared with <small>optional: the email address(es) it was given to</small></span><input id="hc-prev-who" type="text" inputmode="email" autocomplete="off" spellcheck="false" placeholder="name@customer.com" /></label>
      ${preview.loadable === false ? `<p class="hc-warn-box"><b>Nothing in it to load.</b> This file keeps only its totals: it is a copy saved from the Command Center after an earlier report was brought in, and has no backlog, plan or projects in it. Kept as a report, it cannot fill the calculator. Upload the original report file instead (the one its SE made on that date).</p>` : ''}
      <label class="check hc-prev-load"${preview.loadable === false ? ' hidden' : ''}><input type="checkbox" id="hc-prev-load" ${preview.loadable === false ? '' : 'checked'} /> <span><b>Load its figures into the calculator</b><small>Triage &amp; remediation, Fusion and the settings, as the report has them. This replaces what the calculator holds for ${esc(account.name)} now.</small></span></label>
      ${preview.old ? `<p class="hint">Made with an earlier version of the calculator: its figures are read from the page and worked out again with today’s model (<b>${num(preview.worked)}</b> credits against the ${num(preview.total)} it shows; an earlier saving such as FAE is not counted).</p>` : ''}
      <p class="hint">It is kept as a <b>previous quote</b>, with its own date and figures, exactly as it was given.</p>
      <div class="hc-dialog-actions"><button value="cancel" class="ghost">Cancel</button><button value="ok" class="primary">${preview.sameName ? 'Keep it' : 'Keep it here anyway'}</button></div></form>`;
    document.body.append(dlg);
    dlg.addEventListener('close', async () => {
      const ok = dlg.returnValue === 'ok';
      const who = dlg.querySelector('#hc-prev-who').value.trim();
      const load = dlg.querySelector('#hc-prev-load').checked;
      dlg.remove();
      if (!ok) return;
      try {
        await server(`/api/cc/accounts/${encodeURIComponent(account.id)}/previous-report`, { method: 'POST', body: { html, dryRun: false, confirm: true, sharedWith: who, load } });
        if (load) {
          toast(`The previous report is kept with ${account.name}, and its figures are in the calculator.`, 'ok', 9000);
          return void setTimeout(() => location.reload(), 900);
        }
        toast(`The previous report (${num(preview.total)} credits${preview.madeAt ? `, ${fmtDateTime(preview.madeAt)}` : ''}) is kept with ${account.name}${who ? `, shared with ${who}` : ''}.`, 'ok', 9000);
        showAccount(account.id);
        calculator.refresh?.();
      } catch (error) {
        toast(error.message, 'bad', 9000);
      }
    });
    dlg.showModal();
  });
  $('hc-upload').addEventListener('change', async (event) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file || !account) return;
    const html = await file.text();
    let preview;
    try {
      preview = await server(`/api/cc/accounts/${encodeURIComponent(account.id)}/customer-version`, { method: 'POST', body: { html, dryRun: true } });
    } catch (error) {
      return toast(error.message, 'bad', 9000);
    }
    const delta = preview.sentTotal ? preview.total - preview.sentTotal : null;
    $('hc-cv-body').innerHTML = `<p>${preview.sameName ? '' : `<b class="hc-req">Made for "${esc(preview.customer)}", not ${esc(account.name)}.</b> `}Their numbers, worked out again by the calculator:</p>
      <div class="hc-delta"><div><small>As sent</small><b>${num(preview.sentTotal)}</b></div><div><small>Their version</small><b>${num(preview.total)}</b></div>${delta !== null ? `<div><small>Difference</small><b>${delta > 0 ? '+' : ''}${num(delta)}</b></div>` : ''}</div>
      ${preview.loadable === false ? `<p class="hc-warn-box"><b>Nothing in it to load into the calculator.</b> This file keeps only its totals: it is a copy saved from the Command Center after an earlier report was brought in, and has no backlog, plan or projects in it. Kept as a report, it cannot fill the calculator. Upload the original report file instead (the one its SE made on that date).</p>` : ''}
      ${preview.changes.length ? `<div class="hc-changes"><b>What they changed</b><ul>${preview.changes.map((c) => `<li>${esc(c)}</li>`).join('')}</ul></div>` : '<p class="hint">They changed nothing: the figures are as sent.</p>'}`;
    const dlg = $('hc-cv-dialog');
    dlg.returnValue = '';
    dlg.showModal();
    dlg.addEventListener('close', async () => {
      if (dlg.returnValue !== 'ok') return;
      try {
        await server(`/api/cc/accounts/${encodeURIComponent(account.id)}/customer-version`, { method: 'POST', body: { html, dryRun: false, confirm: true, makePrimary: $('hc-cv-primary').checked, applyPreferences: $('hc-cv-prefs').checked, note: $('hc-cv-note').value } });
        toast(`The customer's version is recorded${$('hc-cv-primary').checked ? ' as the primary report' : ''}${$('hc-cv-prefs').checked ? ', and their numbers are now this opportunity\u2019s' : ''}.`, 'ok', 9000);
        if ($('hc-cv-prefs').checked) return void setTimeout(() => location.reload(), 900);
        await calculator.load();
        showAccount(account.id);
      } catch (error) {
        toast(error.message, 'bad', 9000);
      }
    }, { once: true });
  });

  $('hc-sf-save').addEventListener('click', async () => {
    // No account yet: the name and this link make it.
    if (!account) {
      if (!$('hc-name').value.trim() && newName) $('hc-name').value = newName;
      if (!$('hc-name').value.trim()) {
        toast('Type the customer\u2019s name as in Salesforce, then press Enter.', 'warn');
        return $('hc-name').focus();
      }
      naming = true;
      return $('hc-name').dispatchEvent(new Event('change'));
    }
    if (await linkTaken($('hc-sf').value, account.id)) {
      $('hc-sf').value = account.salesforceUrl ?? '';
      return;
    }
    try {
      await server(`/api/cc/accounts/${encodeURIComponent(account.id)}`, { method: 'PUT', body: { salesforceUrl: $('hc-sf').value } });
      toast('Salesforce link saved.', 'ok');
      showAccount(account.id);
    } catch (error) {
      toast(error.message, 'bad', 9000);
    }
  });
  $('hc-sf').addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      $('hc-sf-save').click();
    }
  });
  // The link, read as it is pasted: what it is, or what is wrong; a good one is saved at once.
  const sfHint = document.createElement('small');
  sfHint.className = 'hc-sf-hint';
  $('hc-sf').closest('.hc-sf').append(sfHint);
  let sfTimer = null;
  $('hc-sf').addEventListener('input', () => {
    const r = sfRead($('hc-sf').value);
    sfHint.textContent = r.error ?? `✓ ${r.label}`;
    sfHint.className = `hc-sf-hint ${r.error ? 'bad' : 'ok'}`;
    clearTimeout(sfTimer);
    if (!r.error && account && $('hc-sf').value.trim() !== (account.salesforceUrl ?? '')) sfTimer = setTimeout(() => $('hc-sf-save').click(), 500);
  });
  $('hc-owner').addEventListener('change', async () => {
    if (!account) return;
    try {
      await server(`/api/cc/accounts/${encodeURIComponent(account.id)}`, { method: 'PUT', body: { ownerId: $('hc-owner').value } });
      account.ownerId = $('hc-owner').value;
      $('hc-owner').querySelector('option[value=""]')?.remove();
      gate();
      toast('Accountable SE changed.', 'ok');
    } catch (error) {
      toast(error.message, 'bad');
    }
  });
  $('hc-team').addEventListener('change', () => {
    try {
      localStorage.setItem(TEAM_KEY, $('hc-team').value);
      localStorage.removeItem(OPEN_KEY);
    } catch {}
    location.href = `/calculator?team=${encodeURIComponent($('hc-team').value)}`;
  });
  $('hc-signout').addEventListener('click', async () => {
    try {
      await server('/api/auth/signout', { method: 'POST', body: {} });
    } catch {}
    location.href = '/#/login';
  });

  // ---- Theme: the same picker as the dashboard's, saved to this person ---------------------------------
  $('cc-theme').addEventListener('click', () => {
    $('cc-menu').hidden = true;
    const dlg = $('cc-theme-dialog');
    const paint = () => {
      $('cc-modes').innerHTML = ['light', 'dark', 'system'].map((m) => `<button type="button" data-m="${m}" class="${look.mode === m ? 'primary' : ''}">${m[0].toUpperCase()}${m.slice(1)}</button>`).join('');
      $('cc-swatches').innerHTML = ACCENTS.map(([id, name, note]) => `<button type="button" class="cc-swatch${look.accent === id ? ' on' : ''}" data-a="${id}"><span class="cc-sw ${id}"></span><b>${name}</b><small>${note}</small></button>`).join('') +
        (look.accent === 'command' ? `<div class="cc-ops-pick"><small>Command Center colour</small>${OPS.map(([id, c]) => `<button type="button" data-o="${id}" style="--c:${c}" class="${look.ops === id ? 'on' : ''}" title="${id}" aria-label="${id}"></button>`).join('')}</div>` : '');
    };
    paint();
    dlg.onclick = async (event) => {
      const b = event.target.closest?.('[data-m],[data-a],[data-o]');
      if (!b) return;
      if (b.dataset.o) {
        look.ops = b.dataset.o;
        applyOps(look.ops);
        paint();
        try {
          await server('/api/me/prefs', { method: 'PUT', body: { ops: look.ops } });
        } catch {}
        return;
      }
      if (b.dataset.m) look.mode = b.dataset.m;
      if (b.dataset.a) look.accent = b.dataset.a;
      applyTheme(look.mode, look.accent);
      paint();
      try {
        await server('/api/me/prefs', { method: 'PUT', body: { mode: look.mode, accent: look.accent } });
      } catch {}
    };
    dlg.showModal();
  });

  // ---- The calculator's tabs (in the calculator, app.js switches them) -------------------------------------------
  const showTab = (tab) => {
    const group = tab.closest('[data-ptabs]').dataset.ptabs;
    for (const t of document.querySelectorAll(`[data-ptabs="${group}"] [data-pt]`)) {
      const on = t === tab;
      t.classList.toggle('active', on);
      t.setAttribute('aria-selected', String(on));
      t.tabIndex = on ? 0 : -1;
    }
    for (const panel of document.querySelectorAll(`[data-ptpanel^="${group}:"]`)) panel.hidden = panel.dataset.ptpanel !== `${group}:${tab.dataset.pt}`;
  };
  for (const bar of document.querySelectorAll('[data-ptabs]')) {
    const first = bar.querySelector('[data-pt]');
    if (first) showTab(first);
  }
  document.addEventListener('click', (event) => {
    const tab = event.target.closest?.('[data-ptabs] [data-pt]');
    if (tab) showTab(tab);
  });
  document.addEventListener('keydown', (event) => {
    const tab = event.target.closest?.('[data-ptabs] [data-pt]');
    if (!tab || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    const tabs = [...tab.closest('[data-ptabs]').querySelectorAll('[data-pt]')].filter((t) => !t.hidden);
    const i = tabs.indexOf(tab);
    const next = tabs[event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : (i + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length];
    event.preventDefault();
    showTab(next);
    next.focus();
  });

  // ---- The calculator ---------------------------------------------------------------------------------
  let connected = false;
  calculator = initCalculator({
    sure,
    api,
    $,
    esc,
    toast,
    setStatus,
    showError,
    handleAuthLoss: (error) => error?.status === 401,
    fmtDateTime,
    me: () => ({ organisationName: cfg.organisationName ?? '', user: { name: cfg.user?.name ?? '' } }),
    can: (p) => perms.has(p),
    standalone: true,
    canRead: () => connected,
    canGit: () => true,
    // Impact (beta): on only for an account whose SE turned it on (and confirmed its currency).
    impactOn: () => Boolean(account?.impactEnabled),
    // The estimate kept with the open account goes into its report where the Admin allows it and the SE ticked it.
    estimateOf: () => (cfg.estimate?.report ? estimateOf() : null),
    estimateInTotal,
    sampleFile: (name) => fetch(`/calc-assets/samples/${encodeURIComponent(name)}`, { credentials: 'same-origin' }),
  });
  showAccount(null);

  /**
   * Each Salesforce opportunity or account link belongs to one account. When `url` is already another account's
   * (other than `exceptId`), says which and offers to open it, or its projection here; true when it was taken.
   */
  let askingLink = null; // the link being asked about: asked once, however many ways it was saved
  async function linkTaken(url, exceptId = '') {
    const key = String(url ?? '').trim();
    if (askingLink === key) return true;
    askingLink = key;
    try {
      return await askLinkTaken(key, exceptId);
    } finally {
      // Kept a moment, so the save that came with the same keystroke does not ask again.
      setTimeout(() => {
        if (askingLink === key && !document.querySelector('dialog.hc-link-taken[open]')) askingLink = null;
      }, 400);
    }
  }
  async function askLinkTaken(url, exceptId) {
    let taken = null;
    try {
      ({ taken } = await server(`/api/cc/salesforce-taken?url=${encodeURIComponent(String(url ?? '').trim())}&except=${encodeURIComponent(exceptId)}`));
    } catch {
      return false; // the server refuses it again on saving, and says why
    }
    if (!taken) return false;
    const dlg = document.createElement('dialog');
    dlg.className = 'hc-dialog hc-link-taken';
    const who = `${esc(taken.owner)}${taken.team ? ` · ${esc(taken.team)}` : ''}`;
    dlg.innerHTML = `<form method="dialog"><h2>This opportunity already exists</h2>
      <p><b>${esc(taken.name)}</b> (${who}) already has this Salesforce link${taken.salesforceId ? ` <span class="hc-pill">${esc(taken.salesforceId)}</span>` : ''}. Each Salesforce opportunity or account belongs to one opportunity here, so another is not made.</p>
      ${taken.canOpen ? '<p>Do you want to open that opportunity, or its projection in the calculator?</p>' : `<p class="hint">${taken.starting ? 'It is being started by its Sales Engineer' : 'It is not in a team you work in, or is still a draft of its Sales Engineer'}: ask ${esc(taken.owner)} to share it, or to change its link if this is a different opportunity.</p>`}
      <div class="hc-dialog-actions"><button value="cancel" class="ghost">${taken.canOpen ? 'Cancel' : 'Close'}</button>${taken.canOpen ? `<button value="account" class="ghost">Open the opportunity</button>${taken.calculator ? '<button value="calc" class="primary">Open its projection</button>' : ''}` : ''}</div></form>`;
    document.body.append(dlg);
    dlg.addEventListener('close', () => {
      const v = dlg.returnValue;
      dlg.remove();
      askingLink = null;
      if (v === 'account') location.href = `/#/accounts/${encodeURIComponent(taken.id)}`;
      else if (v === 'calc') location.href = `/calculator?team=${encodeURIComponent(taken.teamId)}&account=${encodeURIComponent(taken.id)}`;
    });
    dlg.showModal();
    return true;
  }

  // ---- The customer's name, as in Salesforce: names, opens and starts accounts (the calculator’s Customer ▾ menu is hidden) -------
  const picker = $('calc-customer');
  const names = () => [...picker.options].map((o) => ({ id: o.value, name: o.textContent.trim() }));
  const openName = () => picker.selectedOptions[0]?.textContent.trim() ?? '';
  let newName = ''; // a new account's name, typed and waiting for its Salesforce link
  const syncName = () => {
    $('hc-names').innerHTML = names().map((x) => `<option value="${esc(x.name)}"></option>`).join('');
    if (document.activeElement !== $('hc-name')) $('hc-name').value = picker.value ? openName() : newName;
    $('hc-account').classList.toggle('missing-name', !picker.value);
  };
  new MutationObserver(syncName).observe(picker, { childList: true, subtree: true, characterData: true, attributes: true });
  picker.addEventListener('change', syncName);
  let starting = false;
  let naming = false; // + New: the next name typed starts an account
  /** A new account, named: the calculator’s own New customer, then its name field. */
  async function startAccount(name) {
    starting = true;
    const before = picker.value;
    $('calc-new').click();
    for (let i = 0; i < 200 && (!picker.value || picker.value === before); i++) await new Promise((r) => setTimeout(r, 50));
    const field = $('calc-name');
    field.value = name;
    field.dispatchEvent(new Event('input'));
    field.dispatchEvent(new Event('change'));
    starting = false;
    syncName();
  }
  $('hc-name').addEventListener('change', async () => {
    const typed = $('hc-name').value.trim();
    if (!typed || starting) return syncName();
    const match = names().find((x) => x.name.toLowerCase() === typed.toLowerCase());
    if (match && match.id !== picker.value) {
      // One of the team's accounts: open it.
      picker.value = match.id;
      picker.dispatchEvent(new Event('change'));
      return;
    }
    if (match) return;
    if (!picker.value || naming) {
      // Made only with its Salesforce link: asked for here, before anything is saved. The name stays as typed meanwhile.
      const sf = $('hc-sf').value.trim();
      const check = sfRead(sf);
      if (!sf || check.error) {
        naming = true;
        newName = typed;
        toast(sf ? check.error : `Paste ${typed}\u2019s Salesforce opportunity or account link too: the opportunity is made with both.`, 'warn', 7000);
        $('hc-sf').focus();
        return;
      }
      // One account per Salesforce opportunity or account: when the link is already an account's, that one is offered.
      if (await linkTaken(sf)) return;
      // The same customer already has an account (in any team, however its name is written): said, and asked.
      try {
        const { similar } = await server(`/api/cc/accounts-similar?name=${encodeURIComponent(typed)}`);
        if (similar?.length && !await sure(`${similar.length === 1 ? 'An opportunity of this name already exists.' : 'Opportunities of this name already exist.'} Make a new opportunity anyway (another opportunity of the same customer)?\n\n${similar.map((x) => `${x.name} · ${x.team}${x.owner ? ` · ${x.owner}` : ''}${x.salesforceId ? ` · ${x.salesforceId}` : ''}`).join('\n')}\n\nOpen it from the name list if it is the same opportunity.`)) return;
      } catch {}
      naming = false;
      newName = '';
      $('hc-name').placeholder = 'Type the opportunity\u2019s name, or pick one';
      pendingSf = sf;
      return startAccount(typed).catch((error) => toast(error.message, 'bad'));
    }
    // The open account's name, as Salesforce has it.
    const field = $('calc-name');
    field.value = typed;
    field.dispatchEvent(new Event('input'));
    field.dispatchEvent(new Event('change'));
    toast(`Renamed to ${typed}.`, 'ok', 3000);
  });
  $('hc-name').addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      $('hc-name').dispatchEvent(new Event('change'));
    }
  });
  // + New: a clean page for a new calculation. The open projection is saved and closed, the account panel emptied,
  // the customer's Checkmarx One key and git tokens dropped (a new customer is a new tenant); then the new name.
  async function freshStart({ focus = true } = {}) {
    naming = true;
    try {
      localStorage.removeItem(OPEN_KEY);
    } catch {}
    calculator.close?.();
    if (cxState.connected) {
      try {
        showState(await server('/api/cc/cxone/disconnect', { method: 'POST', body: {} }));
      } catch {}
    }
    for (const t of [...(calculator.git?.list?.() ?? [])].reverse()) calculator.git.remove?.(calculator.git.list().indexOf(t));
    for (const id of ['sa-key', 'hc-git-token', 'hc-git-address', 'sa-base', 'sa-iam', 'sa-tenant']) if ($(id)) $(id).value = '';
    for (const id of ['sa-connect-status', 'hc-git-status']) if ($(id)) $(id).textContent = '';
    gitShow?.();
    gitList?.();
    fold(false);
    await showAccount(null);
    syncName();
    const field = $('hc-name');
    field.value = '';
    field.placeholder = 'The new opportunity\u2019s name, as in Salesforce, then Enter';
    if (focus) {
      field.focus();
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  }
  $('hc-new').addEventListener('click', () => freshStart());
  $('hc-name').addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && naming) {
      naming = false;
      $('hc-name').placeholder = 'Type the opportunity\u2019s name, or pick one';
      syncName();
      $('hc-name').blur();
    }
  });
  $('hc-name').addEventListener('blur', () => setTimeout(() => !naming && syncName(), 200));
  // ---- Projection settings: collapsed until opened (the Read button stays in view) ------------------------------
  const heart = document.getElementById('calc-heart');
  const heartHead = heart?.querySelector('.calc-heart-head');
  if (heart && heartHead) {
    const HEART_KEY = 'cc-heart-open';
    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'ghost sm hc-heart-toggle';
    heartHead.append(toggle);
    const set = (open) => {
      heart.classList.toggle('hc-collapsed', !open);
      toggle.textContent = open ? 'Hide settings ▴' : 'Show settings ▾';
      toggle.setAttribute('aria-expanded', String(open));
      try {
        localStorage.setItem(HEART_KEY, open ? '1' : '0');
      } catch {}
    };
    let open = false;
    try {
      open = localStorage.getItem(HEART_KEY) === '1';
    } catch {}
    set(open);
    heartHead.addEventListener('click', (e) => {
      if (e.target.closest('a')) return;
      set(heart.classList.contains('hc-collapsed'));
    });
  }
  // ---- The top bar: as on the dashboard -----------------------------------------------------------------
  const lights = async () => {
    try {
      const st = await server('/api/status');
      const light = (on, label, title, href, warn = false) => `<a class="cc-light ${on ? (warn ? 'warn' : 'on') : 'off'}" href="${href}" title="${esc(title)}"><i></i>${esc(label)}</a>`;
      $('cc-lights').innerHTML = [
        st.update ? light(true, `${st.update.version} ready`, 'A newer version is ready', '/#/admin/updates', true) : '',
      ].join('');
    } catch {}
    setTimeout(lights, 30_000);
  };
  lights();
  $('cc-mode').addEventListener('click', async () => {
    look.mode = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    applyTheme(look.mode, look.accent);
    try {
      await server('/api/me/prefs', { method: 'PUT', body: { mode: look.mode } });
    } catch {}
  });
  $('cc-who2').addEventListener('click', (e) => {
    e.stopPropagation();
    $('cc-menu').hidden = !$('cc-menu').hidden;
  });
  document.addEventListener('click', (e) => {
    if (!e.target.closest('.cc-me2')) $('cc-menu').hidden = true;
  });
  const jump = () => {
    const dlg = $('cc-jump-dialog');
    const can = (p) => perms.has(p);
    const pages = [['Overview', '/#/overview', can('dashboard.view')], ['Opportunities', '/#/accounts', can('dashboard.view')], ['CxOne API audit', '/#/activity', true], ['Fusion engines & rates', '/#/rates', can('users.manage') || ADMIN_PERMS.some(can)], ['People & roles', '/#/people', true], ['Teams', '/#/teams', true], ['Settings', '/#/admin', ADMIN_PERMS.some(can)], ['Updates', '/#/admin/updates', can('system.update')], ['Audit log', '/#/audit', can('audit.view')], ['Quick guide', '/#/guide', true], ['Get help', '/#/help', true], ['Submit a support case', '/#/help/case', true], ['Request an enhancement', '/#/help/enhancement', true], ['About', '/#/about', true]].filter((x) => x[2]).map(([t, href]) => ({ t, sub: 'Page', href }));
    const accts = names().map((x) => ({ t: x.name, sub: 'Opportunity · open in the calculator', id: x.id }));
    let sel = 0;
    let items = [];
    const draw = () => {
      const q = $('cc-jq').value.trim().toLowerCase();
      items = [...accts, ...pages].filter((x) => !q || `${x.t} ${x.sub}`.toLowerCase().includes(q)).slice(0, 40);
      sel = Math.min(sel, Math.max(0, items.length - 1));
      $('cc-jl').innerHTML = items.map((x, i) => `<button type="button" class="${i === sel ? 'on' : ''}" data-i="${i}"><b>${esc(x.t)}</b><small>${esc(x.sub)}</small></button>`).join('') || '<p class="hc-sub">Nothing matches.</p>';
    };
    const open = (x) => {
      dlg.close();
      if (x.href) location.href = x.href;
      else {
        picker.value = x.id;
        picker.dispatchEvent(new Event('change'));
      }
    };
    $('cc-jq').value = '';
    $('cc-jq').oninput = () => ((sel = 0), draw());
    $('cc-jq').onkeydown = (e) => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        sel = (sel + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % Math.max(1, items.length);
        draw();
      } else if (e.key === 'Enter' && items[sel]) open(items[sel]);
    };
    $('cc-jl').onclick = (e) => {
      const b = e.target.closest('[data-i]');
      if (b) open(items[Number(b.dataset.i)]);
    };
    dlg.onclick = (e) => e.target === dlg && dlg.close();
    draw();
    dlg.showModal();
    $('cc-jq').focus();
  };
  $('cc-jump').addEventListener('click', jump);
  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      jump();
    }
  });
  // ---- One compact panel: where the data comes from, folded to a line once connected ------------------------------
  const panes = [...document.querySelectorAll('.hc-pane')];
  const pick = (src) => {
    for (const b of document.querySelectorAll('.hc-seg [data-src]')) {
      const on = b.dataset.src === src;
      b.classList.toggle('on', on);
      b.setAttribute('aria-selected', String(on));
    }
    for (const p of panes) p.hidden = p.dataset.pane !== src;
    // A Fusion-only customer (Git or cloc-fusion): Impact (soft savings of triage & remediation) and the Checkmarx One
    // key's state do not apply; Impact stays in view when it is already on, to turn it off.
    $('hc-account').dataset.src = src;
    $('hc-account').classList.toggle('impact-on', $('hc-impact').checked);
    // In a meeting the account panel is hidden: the page itself says which Fusion tab belongs to the source.
    document.documentElement.dataset.src = src;
    renderStatus();
    // Code from Git and from a cloc-fusion report share one tab: Fusion · from Git.
    if (meeting && src !== 'cxone') document.querySelector('[data-ptabs="calculator"] [data-pt="fusion-git"]')?.click();
  };
  $('hc-impact').addEventListener('change', () => $('hc-account').classList.toggle('impact-on', $('hc-impact').checked));
  for (const b of document.querySelectorAll('.hc-seg [data-src]')) b.addEventListener('click', () => pick(b.dataset.src));
  // The customer's cloc-fusion report, given here: read by the calculator's own importer, which takes any of the files
  // cloc-fusion writes. Its repositories join those counted from git, on Fusion · from Git; what it read shows beside.
  $('hc-cf-dl').addEventListener('click', () => document.getElementById('calc-cf-download')?.click());
  $('hc-cf-file').addEventListener('change', (e) => {
    const files = e.target.files;
    const into = document.getElementById('calc-cf-file');
    if (!files?.length || !into) return;
    pick('cloc');
    into.files = files;
    into.dispatchEvent(new Event('change', { bubbles: true }));
    e.target.value = '';
    document.querySelector('[data-ptabs="calculator"] [data-pt="fusion-git"]')?.click();
    document.querySelector('input[name="calc-fnew-way"][value="report"]')?.click();
  });
  {
    const said = document.getElementById('calc-cf-status');
    if (said) new MutationObserver(() => {
      if (!said.textContent.trim()) return;
      $('hc-cf-status').textContent = said.textContent;
      $('hc-cf-status').className = `status ${/ok/.test(said.className) ? 'ok' : 'muted'}`;
    }).observe(said, { childList: true, characterData: true, subtree: true, attributes: true, attributeFilter: ['class'] });
  }
  // Git and cloc-fusion are the calculator's own Fusion tabs: open the one asked for, and bring it into view.
  for (const b of document.querySelectorAll('[data-open-tab]')) b.addEventListener('click', () => {
    const tab = document.querySelector(`[data-ptabs="calculator"] [data-pt="${b.dataset.openTab}"]`);
    if (!tab) return;
    tab.click();
    fold(true);
    setTimeout(() => {
      tab.scrollIntoView({ behavior: 'smooth', block: 'start' });
      document.querySelector(`[data-ptpanel="calculator:${b.dataset.openTab}"] input:not([type=hidden]), [data-ptpanel="calculator:${b.dataset.openTab}"] button`)?.focus({ preventScroll: true });
    }, 60);
  });
  // ---- Git: one field for the token; the platform is told from the token itself ----
  const GIT_NAMES = { github: 'GitHub', gitlab: 'GitLab', bitbucket: 'Bitbucket', azure: 'Azure DevOps' };
  const GIT_HOME = { github: 'https://github.com', gitlab: 'https://gitlab.com', bitbucket: 'https://bitbucket.org', azure: 'https://dev.azure.com/your-organisation' };
  const gitKind = (raw) => {
    const t = raw.trim();
    if (!t) return null;
    const known = calculator?.git?.detect?.(t);
    if (known) return known;
    if (/^(ghp_|github_pat_|gho_|ghu_|ghs_|ghr_)/.test(t)) return 'github';
    if (/^gl[a-z]{1,4}-/.test(t)) return 'gitlab';
    if (/^(ATBB|ATCTT|ATATT|BBDC-)/.test(t)) return 'bitbucket';
    // Azure DevOps: the new 84-character tokens carry AZDO; the older ones are 52 letters a–z and 2–7.
    if (/AZDO/.test(t) || /^[a-z2-7]{52}$/.test(t)) return 'azure';
    return null;
  };
  const gitKindNow = () => gitKind($('hc-git-token').value) ?? ($('hc-git-provider').value || null);
  function gitShow() {
    const typed = $('hc-git-token').value.trim();
    const found = gitKind(typed);
    $('hc-git-provider').hidden = !typed || Boolean(found);
    $('hc-git-kind').className = `hc-git-kind ${found ? 'ok' : typed ? 'ask' : ''}`;
    $('hc-git-kind').textContent = found ? `✓ ${GIT_NAMES[found]}` : typed ? 'Not told by the token: pick the host' : '';
    const kind = gitKindNow();
    $('hc-git-address').placeholder = kind ? GIT_HOME[kind] : 'https://github.com';
    $('hc-git-go').textContent = kind ? `Connect to ${GIT_NAMES[kind]} →` : 'Connect to Git →';
  }
  // What the Git count says (its progress, its result, why it could not go on) shows under the token, where it was given.
  {
    const mirror = () => {
      const st = document.getElementById('calc-git-status');
      const prog = document.getElementById('calc-git-progress');
      const sum = document.getElementById('calc-git-summary');
      const out = $('hc-git-status');
      if (!out || !st) return;
      const progress = prog && !prog.hidden ? prog.innerText.replace(/\s+/g, ' ').trim().slice(0, 220) : '';
      const summary = sum && !sum.hidden ? sum.innerText.replace(/\s+/g, ' ').trim().slice(0, 220) : '';
      const said = st.textContent.trim();
      const text = said || progress || summary;
      if (!text) return;
      out.textContent = text;
      out.className = `status ${/error|bad/.test(st.className) && said ? 'error' : /ok/.test(st.className) || (!said && summary) ? 'ok' : 'muted'}`;
    };
    const watch = new MutationObserver(mirror);
    for (const id of ['calc-git-status', 'calc-git-progress', 'calc-git-summary']) {
      const el = document.getElementById(id);
      if (el) watch.observe(el, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['class', 'hidden'] });
    }
  }
  $('hc-git-token').addEventListener('input', gitShow);
  $('hc-git-provider').addEventListener('change', gitShow);
  function gitList() {
    const list = calculator?.git?.list?.() ?? [];
    $('hc-git-list').hidden = !list.length;
    $('hc-git-list').innerHTML = list.map((x, i) => `<span class="hc-git-chip"><b>${esc(x.platform)}</b> <code>${esc(x.masked)}</code> ${esc(x.host)} <button type="button" class="link" data-git-drop="${i}" aria-label="Remove this token">✕</button></span>`).join('');
  }
  $('hc-git-list').addEventListener('click', (event) => {
    const b = event.target.closest('[data-git-drop]');
    if (!b) return;
    calculator?.git?.remove?.(Number(b.dataset.gitDrop));
    gitList();
  });
  calculator?.git?.onChange?.(gitList);
  $('hc-git').addEventListener('submit', async (event) => {
    event.preventDefault();
    const token = $('hc-git-token').value.trim();
    const status = $('hc-git-status');
    if (!token) return void (status.textContent = 'Paste the customer’s read-only token first.');
    const provider = gitKindNow();
    if (!provider) {
      $('hc-git-provider').hidden = false;
      $('hc-git-provider').focus();
      return void (status.textContent = 'This token does not say which platform it is for: pick the git host.');
    }
    const added = calculator?.git?.add?.({ provider, address: $('hc-git-address').value.trim(), token });
    if (!added) return void (status.textContent = 'The calculator could not take this token: open Fusion · from Git.');
    $('hc-git-token').value = '';
    gitShow();
    gitList();
    status.textContent = `${GIT_NAMES[added]} token added: finding its organisations and counting the repositories…`;
    calculator.git.open?.();
    calculator.git.count?.();
    setTimeout(() => document.querySelector('[data-ptpanel="calculator:fusion-git"]')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 400);
  });
  gitShow();

  // ---- In a meeting with the customer: this account's calculator alone, in a new tab ----------------------------
  $('hc-meet').addEventListener('click', () => {
    if (!account) return;
    const url = `/calculator?team=${encodeURIComponent(account.teamId ?? team)}&account=${encodeURIComponent(account.id)}&meeting=1`;
    window.open(url, '_blank', 'noopener');
  });
  function meetingHead() {
    const head = $('hc-meet-head');
    if (!meeting || !head) return;
    head.hidden = false;
    // Where the data comes from (Checkmarx One, Git for a Fusion-only customer, or cloc-fusion) stays to hand in the
    // meeting: the same picker, moved under the title, so the customer's own token or report can be taken there.
    const src = document.querySelector('.hc-account .hc-src');
    if (src && !document.getElementById('hc-meet-src')) {
      const strip = document.createElement('div');
      strip.id = 'hc-meet-src';
      strip.className = 'hc-meet-src';
      head.after(strip);
      strip.append(src);
    }
    const logo = brand.logo || '/brand/logo';
    head.innerHTML = `<div class="hc-mh-brand"><img src="${esc(logo)}" alt="" /><span>${esc(cfg.organisationName || 'Checkmarx')}</span></div>
      <div class="hc-mh-title"><small>Credits projection for</small><h1>${esc(account?.name ?? '…')}</h1><span>${esc(new Date().toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' }))}</span></div>
      <button type="button" class="ghost sm hc-mh-leave" id="hc-mh-leave" title="Back to the full calculator">Leave meeting view</button>`;
    document.title = `${account?.name ?? 'Customer'} · credits projection`;
    $('hc-mh-leave').onclick = () => {
      window.close();
      setTimeout(() => (location.href = location.pathname + location.search.replace(/([?&])meeting=1&?/, '$1').replace(/[?&]$/, '')), 200);
    };
  }
  /** Without the account's Salesforce link nothing is read or generated: the ways in are locked, and say why. */
  function gate() {
    $('hc-meet').disabled = !account;
    meetingHead();
    // Customer Success works for an SE: until one is chosen as accountable, nothing is generated.
    const needSe = Boolean(account) && cfg.role === 'cs' && !$('hc-owner').querySelector(`option[value="${CSS.escape(account.ownerId ?? '')}"]`);
    $('hc-owner').closest('.hc-owner')?.classList.toggle('need-se', needSe);
    const gen = document.getElementById('calc-generate');
    if (gen && needSe) {
      gen.disabled = true;
      gen.title = 'Choose the accountable Sales Engineer first';
    }
    const ok = Boolean(account?.salesforceUrl);
    $('hc-account').classList.toggle('no-sf', Boolean(account) && !ok);
    for (const el of [$('sa-connect-go'), $('sa-key'), $('hc-git-go'), $('hc-git-token'), $('hc-cf-file'), ...document.querySelectorAll('[data-open-tab]'), document.getElementById('calc-generate'), document.getElementById('hc-refresh')]) {
      if (!el) continue;
      el.disabled = !ok;
      el.title = ok ? '' : 'Save the opportunity’s Salesforce link first';
    }
    let note = document.getElementById('hc-sf-gate');
    if (!note) {
      note = document.createElement('p');
      note.id = 'hc-sf-gate';
      note.className = 'hc-sf-gate';
      document.querySelector('.hc-src')?.prepend(note);
    }
    note.hidden = ok || !account;
    note.textContent = 'Save the opportunity’s Salesforce opportunity or account link first: nothing is read or generated without it.';
  }
  function foldSummary() {
    const el = document.getElementById('hc-fold-sum');
    if (!el) return;
    const owner = $('hc-owner').selectedOptions[0]?.textContent ?? '';
    const team = $('hc-team').selectedOptions[0]?.textContent ?? '';
    const sfLabel = account?.salesforceUrl ? `${account.salesforceKind === 'opportunity' ? 'Opportunity' : 'Account'} ${account.salesforceId ?? ''}` : 'No Salesforce link';
    el.innerHTML = `<b>${esc(account?.name ?? 'No opportunity open')}</b>${account ? `<span class="hc-pill ${account.salesforceUrl ? 'ok' : 'bad'}">${esc(sfLabel)}</span><span>${esc(team)}</span><span>${esc(owner)}</span>` : ''}<span class="hc-pill ${cxState.connected ? 'ok' : ''}">${cxState.connected ? `Checkmarx One · ${esc(cxState.tenant)}` : 'Not connected'}</span>${account && !$('hc-upload-l').hidden ? '<button type="button" class="hc-3d" id="hc-fold-cv" title="Bring in the report the customer changed and sent back">⇪ The customer’s version</button>' : ''}${account ? '<button type="button" class="hc-meet-btn sm" id="hc-fold-meet" title="Open only the calculator for this customer, in a new tab"><span class="hc-meet-dot"></span>In meeting</button>' : ''}<button type="button" class="ghost sm" id="hc-unfold">Edit ▾</button>`;
    document.getElementById('hc-unfold').onclick = () => fold(false);
    const fm = document.getElementById('hc-fold-meet');
    if (fm) fm.onclick = () => $('hc-meet').click();
    const cv = document.getElementById('hc-fold-cv');
    if (cv) cv.onclick = () => $('hc-upload').click();
  }
  function fold(on) {
    $('hc-account').classList.toggle('folded', on);
    foldSummary();
  }
  $('hc-fold').addEventListener('click', () => fold(true));
  $('sa-disconnect').addEventListener('click', () => fold(false));
  foldSummary();
  const empty = document.getElementById('calc-empty');
  if (empty) empty.innerHTML = 'No opportunities yet in this team. Type the customer’s name, as in Salesforce, at the top: each opportunity keeps its own Checkmarx One data, plan and Fusion projects, saved as you go.';

  // ---- The customer's Checkmarx One: the key goes to the server, which holds it in memory for this session -------
  const shell = document.querySelector('.shell');
  // A connection is for one account (one customer): open another, and it is not connected until its own key is given.
  let lastCx = null;
  const forThis = (state) => Boolean(state?.connected) && (state.account === undefined || state.account === null || state.account.id === account?.id);
  const showState = (state) => {
    lastCx = state ?? null;
    const other = Boolean(state?.connected) && !forThis(state);
    connected = forThis(state);
    cxState = { connected, tenant: state?.tenant ?? '' };
    renderStatus();
    shell.classList.toggle('can-read', connected);
    $('sa-disconnect').hidden = !connected;
    $('sa-key').placeholder = connected ? 'Connected: paste another key to switch' : 'Paste the API key (not kept: in memory for your session only)';
    setStatus('sa-connect-status', connected ? `Connected to tenant ${state.tenant}` : other ? `Connected for ${state.account.name} (tenant ${state.tenant}), not for this account: paste this opportunity's own API key to read it.` : `Not connected. A prospect not on Checkmarx One: use Code repositories (their cloc-fusion report, or their git token)${cfg.exportsEnabled ? ', or the two exports' : ''}.`, connected ? 'ok' : 'muted');
    calculator.refresh();
  };
  reshowCx = () => showState(lastCx);
  $('sa-connect').addEventListener('submit', async (event) => {
    event.preventDefault();
    const apiKey = $('sa-key').value.trim();
    if (!apiKey) return setStatus('sa-connect-status', 'Paste a Checkmarx One API key first.', 'error');
    setStatus('sa-connect-status', 'Connecting…', 'muted');
    $('sa-connect-go').disabled = true;
    try {
      const remember = $('sa-remember').checked && Boolean(account);
      const state = await server('/api/cc/cxone/connect', { method: 'POST', body: { apiKey, baseUrl: $('sa-base').value, iamUrl: $('sa-iam').value, tenant: $('sa-tenant').value, remember, accountId: account?.id } });
      if (state.saved) {
        toast(`Key kept for ${account.name}: next time, Refresh from Checkmarx One is one click.`, 'ok', 8000);
        showAccount(account.id);
      }
      $('sa-key').value = '';
      showState(state);
      fold(true);
      toast(`Connected to ${state.tenant}: reading Checkmarx One for ${account?.name ?? 'the opportunity'} now.`, 'ok');
      // The key given: read this customer's tenant at once (Read from Checkmarx One, pressed for you), never an earlier read.
      calculator.read();
    } catch (error) {
      setStatus('sa-connect-status', error.message, 'error');
    } finally {
      $('sa-connect-go').disabled = false;
    }
  });
  $('sa-disconnect').addEventListener('click', async () => {
    try {
      showState(await server('/api/cc/cxone/disconnect', { method: 'POST', body: {} }));
    } catch (error) {
      setStatus('sa-connect-status', error.message, 'error');
    }
  });
  server('/api/cc/cxone/status').then(showState, (error) => setStatus('sa-connect-status', error.message, 'error'));

  // The two Checkmarx One exports: behind the Admin's flag (off by default); when on, always collapsed until opened by hand.
  const alt = document.getElementById('calc-alt');
  if (alt) {
    if (!cfg.exportsEnabled) alt.hidden = true;
    else {
      let byHand = 0;
      alt.querySelector('summary')?.addEventListener('click', () => (byHand = Date.now()));
      alt.open = false;
      new MutationObserver(() => {
        if (alt.open && Date.now() - byHand > 600) alt.open = false;
      }).observe(alt, { attributes: true, attributeFilter: ['open'] });
    }
  }
  const impactTab = document.querySelector('[data-ptabs="calculator"] [data-pt="impact"]');
  if (impactTab) impactTab.innerHTML = 'Impact <i class="hc-beta">beta</i>';
  for (const hint of document.querySelectorAll('#page-calculator .hint')) if (hint.textContent.includes('They start from Settings → Impact')) hint.textContent = 'Kept with this account: the minutes to triage and to remediate a finding by hand, and the developers\u2019 hourly rate, in the currency confirmed above.';
  renderStatus();
  // The status strip stays at the top as the page scrolls, and is taller when its chips wrap. Whatever is scrolled to
  // (a tab, a section) stops under it, not behind it.
  {
    const strip = document.querySelector('.hc-status-wrap');
    const room = () => {
      if (!strip || strip.hidden || !strip.offsetHeight) return void document.documentElement.style.removeProperty('scroll-padding-top');
      document.documentElement.style.scrollPaddingTop = `${Math.round((parseFloat(getComputedStyle(strip).top) || 0) + strip.offsetHeight + 12)}px`;
    };
    if (strip && 'ResizeObserver' in window) new ResizeObserver(room).observe(strip);
    window.addEventListener('resize', room);
    room();
  }
  startHelpTips();
  const fresh = !params.get('account');
  await calculator.load({ fresh });
  if (fresh && !meeting) await freshStart();
  watchWork();
}

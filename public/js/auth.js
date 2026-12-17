import { $, api, applyMyTheme, brandHtml, can, esc, go, icon, state } from './core.js';
import { guideHtml, personaOf } from './guide.js';
import { sfRead } from './links.js';
import { signOut } from './shell.js';
/** The calculator page to go back to after signing in (`next` in the address): this site's own, never another's. */
function calculatorNext() {
  const next = new URLSearchParams(location.hash.split('?')[1] ?? '').get('next');
  if (!next || !next.startsWith('/calculator')) return '';
  try {
    const url = new URL(next, location.origin);
    return url.origin === location.origin && url.pathname.startsWith('/calculator') ? `${url.pathname}${url.search}${url.hash}` : '';
  } catch {
    return '';
  }
}
// ---- Sign in --------------------------------------------------------------------------------------------
export function viewLogin() {
  // Linked to Kendra (Settings → Linked apps): ask it once a visit; signed in there, signed in here.
  if (!/[?&]linked=none/.test(location.hash)) {
    let tried = false;
    try {
      tried = sessionStorage.getItem('ftr.linkTried') === '1';
    } catch {}
    if (!tried) {
      try {
        sessionStorage.setItem('ftr.linkTried', '1');
      } catch {}
      fetch('/api/auth/linked').then((r) => r.json()).then((x) => {
        if (!x.kendra || !document.getElementById('login')) return;
        const next = calculatorNext();
        const back = next || (location.hash && !location.hash.startsWith('#/login') ? `/${location.hash}` : '/');
        $('#login').insertAdjacentHTML('beforebegin', '<p class="small muted" id="linked-wait">Checking your Kendra sign-in…</p>');
        location.replace(`${x.kendra}/link/ftr/authorize?to=${encodeURIComponent(back)}`);
      }).catch(() => {});
    }
  }
  $('#app').className = 'app bare';
  $('#app').innerHTML = `
  <div class="auth fade">
    <section class="card">
      <div class="auth-brand">${brandHtml()}</div>
      <h2>Sign in</h2>
      <form class="form" id="login" autocomplete="on">
        <label class="f">Work email<input type="email" name="email" autocomplete="username" required autofocus /></label>
        <label class="f">Password<input type="password" name="password" autocomplete="current-password" required /></label>
        <div class="err" id="err"></div>
        <button class="primary" type="submit">Sign in</button>
        <a href="#/forgot" class="small" id="forgot-link">Forgot your password?</a>
      </form>
      <div id="sso-box" hidden><div class="or"><span>or</span></div><a class="btn sso" id="sso-btn" href="/saml/login">${icon('people')}<span id="sso-label">Sign in with SSO</span></a></div>
      <div class="join-in" id="join-in" hidden><span>New here, or no password yet?</span> <a class="btn" href="#/join">Join with your work email</a></div>
      <p class="foot">Internal use only · <a href="#/legal" data-doc="terms">Terms of use &amp; license</a></p>
    </section>
  </div>`;
  fetch('/api/auth/join').then((r) => r.json()).then((x) => {
    if (!x.available) return;
    $('#join-in').hidden = false;
    $('#join-in a').textContent = `Join with your ${x.domains.map((d) => `@${d}`).join(' or ')} email`;
  }).catch(() => {});
  fetch('/api/auth/sso').then((r) => r.json()).then((x) => {
    if (!x.enabled) return;
    $('#sso-label').textContent = x.label;
    $('#sso-box').hidden = false;
    if (x.passwordsForAdminsOnly) {
      $('#login').classList.add('admins-only');
      $('#login').insertAdjacentHTML('afterbegin', '<p class="small muted">Passwords are kept for Admins: everyone else signs in with single sign-on.</p>');
    }
  }).catch(() => {});
  $('#login').onsubmit = async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    $('#err').textContent = '';
    const button = e.target.querySelector('button');
    button.disabled = true;
    try {
      await api('/api/auth/signin', { method: 'POST', body: { email: f.get('email'), password: f.get('password') } });
      state.me = await api('/api/me');
      applyMyTheme();
      const next = calculatorNext();
      if (next && firstStepsDone()) location.href = next;
      else go(firstStepsDone() ? home() : '/welcome');
    } catch (error) {
      $('#err').textContent = error.message;
    } finally {
      button.disabled = false;
    }
  };
}
// ---- Forgot your password? ------------------------------------------------------------------------------
export function authCard(inner) {
  $('#app').className = 'app bare';
  $('#app').innerHTML = `<div class="auth fade"><section class="card"><div class="auth-brand">${brandHtml()}</div>${inner}<p class="foot">The link goes to your work email, works once and lasts 30 minutes.</p></section></div>`;
}
export async function viewForgot(params) {
  const { available } = await api('/api/auth/reset').catch(() => ({ available: false }));
  if (!available) {
    authCard(`<h2>Forgot your password?</h2><p class="lead">Resetting by email is not set up on this server yet.</p><div class="callout">Ask an Admin: they can give you a new one-time password from <b>People → Edit → Reset password</b>.</div><p class="foot"><a href="#/login">Back to sign in</a></p>`);
    return;
  }
  authCard(`<h2>Forgot your password?</h2><p class="lead">Enter the email you sign in with. If it has an account here, a link to choose a new password is sent to it.</p>
    <form class="form" id="fp"><label class="f">Work email<input type="email" name="email" autocomplete="username" required autofocus value="${esc(params.get('email') ?? '')}" /></label><div class="err" id="err"></div><button class="primary" type="submit">Send me a link</button><a href="#/login" class="small">Back to sign in</a></form>`);
  $('#fp').onsubmit = async (e) => {
    e.preventDefault();
    const button = e.target.querySelector('button');
    button.disabled = true;
    try {
      const r = await api('/api/auth/forgot', { method: 'POST', body: { email: new FormData(e.target).get('email') } });
      authCard(`<h2>Check your email</h2><div class="callout mt">${esc(r.message)}</div><p class="foot"><a href="#/login">Back to sign in</a></p>`);
    } catch (error) {
      $('#err').textContent = error.message;
      button.disabled = false;
    }
  };
}
// ---- Joining by yourself: your work email, then (from the emailed link) your team, role and password --------------
export async function viewJoin(params) {
  const token = params.get('token') ?? '';
  if (!token) {
    const { available, domains = [] } = await api('/api/auth/join').catch(() => ({ available: false }));
    if (!available) {
      authCard('<h2>Join</h2><p class="lead">Joining by yourself is not available on this server yet.</p><div class="callout">Ask an Admin to add you.</div><p class="foot"><a href="#/login">Back to sign in</a></p>');
      return;
    }
    authCard(`<h2>Join</h2><p class="lead">Enter your ${domains.map((d) => `@${esc(d)}`).join(' or ')} email. If you already have access, you get a link to choose a new password; if you are new, a link to finish joining: your team, your role and a password.</p>
      <form class="form" id="jn"><label class="f">Work email<input type="email" name="email" autocomplete="username" required autofocus value="${esc(params.get('email') ?? '')}" /></label><div class="err" id="err"></div><button class="primary" type="submit">Send me the link</button><a href="#/login" class="small">Back to sign in</a></form>`);
    $('#jn').onsubmit = async (e) => {
      e.preventDefault();
      const button = e.target.querySelector('button');
      button.disabled = true;
      try {
        const r = await api('/api/auth/join', { method: 'POST', body: { email: new FormData(e.target).get('email') } });
        authCard(`<h2>Check your email</h2><div class="callout mt">${esc(r.message)}</div><p class="foot"><a href="#/login">Back to sign in</a></p>`);
      } catch (error) {
        $('#err').textContent = error.message;
        button.disabled = false;
      }
    };
    return;
  }
  // The link's secret is not left in the address bar or the history.
  history.replaceState(null, '', `${location.pathname}#/join`);
  let j;
  try {
    j = await api('/api/auth/join/check', { method: 'POST', body: { token } });
  } catch (error) {
    authCard(`<h2>Join</h2><div class="callout warn mt">${esc(error.message)}</div><p class="foot"><a href="#/join">Ask for a new link</a> · <a href="#/login">Sign in</a></p>`);
    return;
  }
  authCard(`<h2>Finish joining</h2><p class="lead">For <b>${esc(j.email)}</b>. Choose where you work and what you do: an Admin reviews it, and can change it.</p>
    <form class="form" id="jf" autocomplete="off">
      <label class="f">Your name<input name="name" maxlength="120" required value="${esc(j.name)}" autocomplete="name" /></label>
      <label class="f">Title <span class="muted">optional</span><input name="title" maxlength="120" placeholder="Senior Sales Engineer" /></label>
      <label class="f">Your team<select name="teamId" required><option value="">Choose…</option>${j.teams.map((t) => `<option value="${esc(t.id)}">${esc(t.path)}</option>`).join('')}</select></label>
      <label class="f">Your role<select name="role" required id="jf-role"><option value="">Choose…</option>${j.roles.map((r) => `<option value="${esc(r.id)}">${esc(r.name)}</option>`).join('')}</select><small class="muted" id="jf-role-what"></small></label>
      <label class="f">Password <span class="muted">at least 12 characters</span><input type="password" name="password" autocomplete="new-password" minlength="12" required /></label>
      <label class="f">Password again<input type="password" name="again" autocomplete="new-password" minlength="12" required /></label>
      <div class="err" id="err"></div><button class="primary" type="submit">Join</button></form>`);
  $('#jf-role').onchange = (e) => ($('#jf-role-what').textContent = j.roles.find((r) => r.id === e.target.value)?.description ?? '');
  $('#jf').onsubmit = async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    if (f.get('password') !== f.get('again')) return ($('#err').textContent = 'The two passwords are not the same.');
    const button = e.target.querySelector('button');
    button.disabled = true;
    try {
      await api('/api/auth/join/confirm', { method: 'POST', body: { token, name: f.get('name'), title: f.get('title'), teamId: f.get('teamId'), role: f.get('role'), password: f.get('password') } });
      state.me = await api('/api/me');
      applyMyTheme();
      go(firstStepsDone() ? home() : '/welcome');
    } catch (error) {
      $('#err').textContent = error.message;
      button.disabled = false;
    }
  };
}
export async function viewReset(params) {
  const token = params.get('token') ?? '';
  // The link's secret is not left in the address bar or the history.
  history.replaceState(null, '', `${location.pathname}#/reset`);
  if (!token) return go('/forgot');
  let who;
  try {
    who = await api('/api/auth/reset/check', { method: 'POST', body: { token } });
  } catch (error) {
    authCard(`<h2>Choose a new password</h2><div class="callout warn mt">${esc(error.message)}</div><p class="foot"><a href="#/forgot">Ask for a new link</a> · <a href="#/login">Sign in</a></p>`);
    return;
  }
  authCard(`<h2>Choose a new password</h2><p class="lead">For <b>${esc(who.email)}</b>. At least 12 characters.</p>
    <form class="form" id="rp"><label class="f">New password<input type="password" name="next" autocomplete="new-password" minlength="12" required autofocus /></label><label class="f">New password again<input type="password" name="again" autocomplete="new-password" minlength="12" required /></label><div class="err" id="err"></div><button class="primary" type="submit">Save my new password</button></form>`);
  $('#rp').onsubmit = async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    if (f.get('next') !== f.get('again')) return ($('#err').textContent = 'The two passwords are not the same.');
    try {
      await api('/api/auth/reset/confirm', { method: 'POST', body: { token, password: f.get('next') } });
      authCard(`<h2>Password changed</h2><div class="callout mt">Your new password is saved and every place you were signed in was signed out. Sign in with it now.</div><p class="foot"><a class="btn primary" href="#/login">Sign in</a></p>`);
    } catch (error) {
      $('#err').textContent = error.message;
    }
  };
}

export { sfRead };
export const firstStepsDone = () => state.me && !state.me.user.mustChangePassword && state.me.terms.accepted && state.me.guideSeen;

// Salesforce links are read as they are typed, wherever one is asked for (the account's link; a sale's opportunity).
document.addEventListener('input', (e) => {
  const el = e.target;
  if (!el.matches?.('input[name="sf"], input[name="opportunityUrl"]')) return;
  let hint = el.parentElement.querySelector('.sf-hint');
  if (!hint) {
    hint = document.createElement('small');
    hint.className = 'sf-hint';
    el.after(hint);
  }
  const r = sfRead(el.value);
  const wrong = !r.error && el.name === 'opportunityUrl' && r.kind !== 'opportunity' ? 'That is the account: a sale needs the opportunity (006…) it was won on.' : '';
  hint.textContent = r.error || wrong || `✓ ${r.label}`;
  hint.className = `sf-hint ${r.error || wrong ? 'bad' : 'ok'}`;
  el.setCustomValidity(r.error || wrong || '');
});
export const HOME_PAGES = [['overview', 'Overview'], ['calculator', 'Calculator'], ['accounts', 'Opportunities'], ['activity', 'CxOne API audit'], ['guide', 'Quick guide']];
/** Where this person lands: their role's home page (set in Roles & permissions), if they may open it. */
export const home = () => {
  const h = state.me?.role?.home;
  if (h === 'calculator' && can('calculator.use')) return '/calculator';
  if ((h === 'overview' || h === 'accounts') && can('dashboard.view')) return `/${h}`;
  if (h === 'activity' || h === 'guide') return `/${h}`;
  return can('dashboard.view') ? '/overview' : '/guide';
};
/**
 * A page that cannot be shown (not for this role, gone, failed): what happened, and a way on, to the person's own home
 * page and to Get help, so nobody is left on a sentence with nowhere to go.
 */
export function stuckHtml(message) {
  const to = home();
  const label = { '/calculator': 'Open the calculator', '/overview': 'Go to Overview', '/accounts': 'Go to Opportunities', '/activity': 'Go to CxOne API audit' }[to] ?? 'Go to the quick guide';
  return `<div class="panel"><div class="empty stuck"><b>${esc(message)}</b><div class="flex"><a class="btn primary" href="${to === '/calculator' ? to : `#${to}`}">${esc(label)}</a><a class="btn ghost" href="#/help">Get help</a></div></div></div>`;
}

// ---- First sign-in: password, terms, quick guide ----------------------------------------------------------
export async function viewWelcome() {
  const me = state.me;
  const step = me.user.mustChangePassword ? 1 : !me.terms.accepted ? 2 : 3;
  $('#app').className = 'app bare';
  const steps = `<div class="steps">${[1, 2, 3].map((n) => `<span class="${n <= step ? 'on' : ''}"></span>`).join('')}</div>`;
  if (step === 1) {
    $('#app').innerHTML = `<div class="wizard fade">${steps}
      <div class="panel"><h1 class="serif">Welcome, ${esc(me.user.name.split(' ')[0])}</h1>
      <p class="muted">Step 1 of 3 · Choose your own password. At least 12 characters; a few words strung together are easy to remember and hard to guess.</p>
      <form class="form" id="pw" autocomplete="off">
        <label class="f">One-time password from your Admin<input type="password" name="current" autocomplete="current-password" required /></label>
        <div class="row"><label class="f">New password<input type="password" name="next" autocomplete="new-password" minlength="12" required /></label>
        <label class="f">New password again<input type="password" name="again" autocomplete="new-password" minlength="12" required /></label></div>
        <div class="err" id="err"></div>
        <div class="flex"><button class="primary" type="submit">Save and continue</button><span class="spacer"></span><button type="button" class="ghost" id="signout2">Sign out</button></div>
      </form></div></div>`;
    $('#signout2').onclick = signOut;
    $('#pw').onsubmit = async (e) => {
      e.preventDefault();
      const f = new FormData(e.target);
      if (f.get('next') !== f.get('again')) return ($('#err').textContent = 'The two new passwords are not the same.');
      try {
        await api('/api/me/password', { method: 'POST', body: { current: f.get('current'), next: f.get('next') } });
        state.me = await api('/api/me');
        viewWelcome();
      } catch (error) {
        $('#err').textContent = error.message;
      }
    };
    return;
  }
  if (step === 2) {
    const terms = await api('/api/terms');
    $('#app').innerHTML = `<div class="wizard fade">${steps}
      <div class="panel"><h1 class="serif">Terms of use</h1>
      <p class="muted">Step 2 of 3 · Version ${esc(terms.version)}. Please read and accept them before you use the command center. They are always at the bottom of every page.</p>
      <div class="terms" tabindex="0">${esc(terms.text)}</div>
      <label class="check mt"><input type="checkbox" id="agree" /><span>I have read and accept the terms of use, and understand the command center is licensed under the PolyForm Internal Use License 1.0.0 for internal business use only.</span></label>
      <div class="err" id="err"></div>
      <div class="flex mt"><button class="primary" id="accept" disabled>Accept and continue</button><span class="spacer"></span><button type="button" class="ghost" id="signout2">Sign out</button></div></div></div>`;
    $('#agree').onchange = (e) => ($('#accept').disabled = !e.target.checked);
    $('#signout2').onclick = signOut;
    $('#accept').onclick = async () => {
      try {
        await api('/api/terms/accept', { method: 'POST', body: {} });
        state.me = await api('/api/me');
        viewWelcome();
      } catch (error) {
        $('#err').textContent = error.message;
      }
    };
    return;
  }
  $('#app').innerHTML = `<div class="wizard wide fade">${steps}<div class="panel gx-panel">${guideHtml(personaOf(), { first: true })}<div class="flex mt gx-done"><button class="primary" id="done">Get started →</button><button type="button" class="ghost" data-doc="guide">Full user guide</button><span class="muted small">This guide is always under <b>Quick guide</b>, just above your name in the menu.</span></div></div></div>`;
  $('#done').onclick = async () => {
    await api('/api/me/guide', { method: 'POST', body: {} }).catch(() => {});
    state.me = await api('/api/me');
    go(home());
  };
}

import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { makePass, readPass } from '../server/link.js';
import { client, reportData, sfLink, start } from './helpers.js';

// Linked apps: one sign-in for this command center and Kendra (server/routes/linked.js, server/link.js).
let env;
before(async () => {
  env = await start();
});
after(async () => {
  await env.close();
  fs.rmSync(env.dataDir, { recursive: true, force: true });
});

test('Kendra and the FTR command center: signed in to one, signed in to the other', async () => {
  const { base } = env;
  assert.equal((await (await fetch(`${base}/api/auth/linked`)).json()).kendra, null);
  assert.match(await (await fetch(`${base}/link/kendra/authorize`)).text(), /Not linked/);

  const se = await client(base, 'se1@t.example');
  assert.equal((await se.put('/api/settings/link', { kendraUrl: 'https://kendra.example.com', newKey: true })).status, 403, 'Admins only');
  const admin = await client(base, 'admin@t.example');
  assert.equal((await admin.put('/api/settings/link', { kendraUrl: 'http://kendra.example.com' })).status, 400, 'https only');
  const made = await admin.put('/api/settings/link', { kendraUrl: 'https://kendra.example.com/', newKey: true });
  assert.equal(made.status, 200);
  const key = made.data.key;
  assert.ok(key.length >= 43 && made.data.ready);
  const shown = await admin.get('/api/settings/link');
  assert.ok(!JSON.stringify(shown.data).includes(key), 'the key is never sent back');
  assert.ok(!fs.readFileSync(`${env.dataDir}/settings.json`, 'utf8').includes(key), 'sealed on disk');
  assert.equal((await (await fetch(`${base}/api/auth/linked`)).json()).kendra, 'https://kendra.example.com');
  assert.deepEqual((await admin.get('/api/me')).data.linked, { kendra: 'https://kendra.example.com' });

  // The menu: Kendra, with a pass for this person.
  const out = await fetch(`${base}/link/kendra?to=%2F%23%2Fpovs`, { headers: { cookie: se.cookie }, redirect: 'manual' });
  assert.equal(out.status, 302);
  const loc = new URL(out.headers.get('location'));
  assert.equal(`${loc.origin}${loc.pathname}`, 'https://kendra.example.com/link/ftr/in');
  assert.equal(loc.searchParams.get('to'), '/#/povs');
  assert.equal(readPass(loc.searchParams.get('pass'), { key, me: 'kendra', from: 'ftr' }).email, 'se1@t.example');

  // Kendra asks who is here: the hop page, then a pass (signed in) or "nobody".
  assert.match(await (await fetch(`${base}/link/kendra/authorize?to=%2F`)).text(), /authorize2/);
  const who = await fetch(`${base}/link/kendra/authorize2?to=%2F`, { headers: { cookie: se.cookie }, redirect: 'manual' });
  assert.match(who.headers.get('location'), /^https:\/\/kendra\.example\.com\/link\/ftr\/in\?pass=/);
  const nobody = await fetch(`${base}/link/kendra/authorize2`, { redirect: 'manual' });
  assert.equal(nobody.headers.get('location'), 'https://kendra.example.com/link/ftr/none');

  // Kendra vouches for someone: a session here, once.
  const pass = makePass({ key, from: 'kendra', to: 'ftr', email: 'SE2@t.example' });
  const inn = await fetch(`${base}/link/kendra/in?pass=${encodeURIComponent(pass)}&to=%2F%23%2Faccounts`, { redirect: 'manual' });
  const set = inn.headers.get('set-cookie');
  assert.match(set ?? '', /HttpOnly; SameSite=Strict/);
  assert.match(await inn.text(), /url=\/#\/accounts/);
  const me = await (await fetch(`${base}/api/me`, { headers: { cookie: set.split(';')[0] } })).json();
  assert.equal(me.user.email, 'se2@t.example');
  assert.ok(!(await fetch(`${base}/link/kendra/in?pass=${encodeURIComponent(pass)}`, { redirect: 'manual' })).headers.get('set-cookie'), 'a pass works once');
  // A pass for the other app, from the wrong key, or for someone without access: refused.
  for (const bad of [makePass({ key, from: 'ftr', to: 'kendra', email: 'se2@t.example' }), makePass({ key: 'x'.repeat(43), from: 'kendra', to: 'ftr', email: 'se2@t.example' }), makePass({ key, from: 'kendra', to: 'ftr', email: 'stranger@else.example' })]) {
    const r = await fetch(`${base}/link/kendra/in?pass=${encodeURIComponent(bad)}`, { redirect: 'manual' });
    assert.ok(!r.headers.get('set-cookie'));
    assert.match(await r.text(), /linked=none/);
  }
  // Somewhere else to land is refused: only this site's own pages.
  const away = await fetch(`${base}/link/kendra/in?pass=${encodeURIComponent(makePass({ key, from: 'kendra', to: 'ftr', email: 'se2@t.example' }))}&to=${encodeURIComponent('//evil.example')}`, { redirect: 'manual' });
  assert.doesNotMatch(await away.text(), /evil/);

  // A Checkmarx address new here: added on arrival as a Sales Engineer in the top team, to be reviewed.
  const jit = await fetch(`${base}/link/kendra/in?pass=${encodeURIComponent(makePass({ key, from: 'kendra', to: 'ftr', email: 'new.se@checkmarx.com', name: 'New SE' }))}`, { redirect: 'manual' });
  assert.ok(jit.headers.get('set-cookie'), 'signed in on arrival');
  const joined = env.app.iam.byEmail('new.se@checkmarx.com');
  assert.equal(joined.role, 'se');
  assert.ok(joined.joined && !joined.joined.reviewedAt, 'listed for review');

  // Kendra reads the team structure with a directory pass, and only with one.
  assert.equal((await fetch(`${base}/link/kendra/directory`)).status, 403);
  assert.equal((await fetch(`${base}/link/kendra/directory`, { headers: { 'X-Link-Pass': makePass({ key, from: 'kendra', to: 'ftr', email: 'se1@t.example' }) } })).status, 403, 'a sign-in pass opens no directory');
  const dir = await (await fetch(`${base}/link/kendra/directory`, { headers: { 'X-Link-Pass': makePass({ key, from: 'kendra', to: 'ftr', purpose: 'directory' }) } })).json();
  assert.ok(dir.teams.some((t) => t.name === 'EMEA' && t.leaderIds.length));
  assert.ok(dir.people.some((p) => p.email === 'se1@t.example' && p.teamId && p.role === 'se'));
  assert.ok(!JSON.stringify(dir).includes('passwordHash'), 'nothing secret');
  // A directory pass signs nobody in.
  assert.ok(!(await fetch(`${base}/link/kendra/in?pass=${encodeURIComponent(makePass({ key, from: 'kendra', to: 'ftr', purpose: 'directory', email: 'se1@t.example' }))}`, { redirect: 'manual' })).headers.get('set-cookie'));

  // Kendra reads the credit projection of an opportunity it follows, by its Salesforce id, with a projections pass.
  const se1 = await client(base, 'se1@t.example');
  const link = sfLink();
  const oppId = /\/(006[A-Za-z0-9]+)\//.exec(link)[1];
  const emea = env.teams.emea.id;
  const made2 = await se1.post('/api/projections', { name: 'Northwind Media', salesforceUrl: link }, { 'X-Team': emea });
  const acct = made2.data.customer.id;
  assert.equal((await se1.post('/api/projections/reports', { customerId: acct, data: reportData(1000, 500) }, { 'X-Team': emea })).status, 200);
  const ask = (purpose, ids) => fetch(`${base}/link/kendra/projections?ids=${ids}`, { headers: { 'X-Link-Pass': makePass({ key, from: 'kendra', to: 'ftr', purpose }) } });
  assert.equal((await ask('directory', oppId)).status, 403, 'a directory pass reads no projection');
  const proj = await (await ask('projections', `${oppId},006AB9999999999,not-an-id`)).json();
  assert.deepEqual(Object.keys(proj.items), [oppId]);
  assert.equal(proj.items[oppId].total, 1650);
  assert.equal(proj.items[oppId].account, 'Northwind Media');
  assert.equal(proj.items[oppId].sold, 0);
  assert.ok(!JSON.stringify(proj).includes('salesforce'), 'only the projection leaves');

  // Its account manager: one of the people in a Sales role, picked on the account, told to Kendra with the projection.
  assert.equal(proj.items[oppId].accountManager, null);
  const { user: ae } = await env.app.iam.create({ email: 'ae.one@t.example', name: 'Ann Executive', role: 'sales', teamId: env.teams.apac.id });
  assert.equal((await se1.put(`/api/cc/accounts/${acct}`, { accountManagerId: env.users.se2.id })).status, 400, 'an SE is not an account manager');
  const amSet = await se1.put(`/api/cc/accounts/${acct}`, { accountManagerId: ae.id });
  assert.equal(amSet.status, 200);
  assert.equal(amSet.data.account.accountManager, 'Ann Executive');
  assert.ok(amSet.data.salesPeople.some((p) => p.id === ae.id), 'Sales people of every team are offered');
  assert.deepEqual((await ask('projections', oppId).then((r) => r.json())).items[oppId].accountManager, { name: 'Ann Executive', email: 'ae.one@t.example' });
  assert.equal((await admin.get('/api/accounts')).data.accounts.find((x) => x.id === acct).accountManager, 'Ann Executive');
  assert.ok((await admin.get('/api/audit?limit=20')).data.events.some((e) => e.action === 'account.update' && e.details?.accountManager === 'Ann Executive'));
  assert.equal((await se1.put(`/api/cc/accounts/${acct}`, { accountManagerId: '' })).data.account.accountManager, '');
  await se1.put(`/api/cc/accounts/${acct}`, { accountManagerId: ae.id });

  // An account linked to the Salesforce account (001…): its projection stands for the opportunities its sales were won on.
  const accLink = `https://acme.lightning.force.com/lightning/r/Account/001AB${'7'.repeat(10)}/view`;
  const wonOn = sfLink();
  const wonId = /\/(006[A-Za-z0-9]+)\//.exec(wonOn)[1];
  const made3 = await se1.post('/api/projections', { name: 'Northwind Media Group', salesforceUrl: accLink }, { 'X-Team': emea });
  assert.equal(made3.status, 200, JSON.stringify(made3.data));
  const acct3 = made3.data.customer.id;
  assert.equal((await se1.post('/api/projections/reports', { customerId: acct3, data: reportData(2000, 0) }, { 'X-Team': emea })).status, 200);
  assert.equal((await ask('projections', wonId).then((r) => r.json())).items[wonId], undefined, 'no sale on it yet');
  assert.equal((await se1.post(`/api/cc/accounts/${acct3}/sales`, { credits: 500, date: new Date().toISOString().slice(0, 10), opportunityUrl: wonOn }, { 'X-Team': emea })).status, 200);
  const viaSale = (await ask('projections', `${wonId},${oppId}`).then((r) => r.json())).items;
  assert.equal(viaSale[wonId].account, 'Northwind Media Group');
  assert.ok(viaSale[wonId].total > 0);
  assert.equal(viaSale[wonId].sold, 500);
  assert.equal(viaSale[oppId].account, 'Northwind Media', 'the account on the opportunity itself is unchanged');

  // In the audit log; and unlinked, nothing more.
  const log = JSON.stringify((await admin.get('/api/audit?limit=200')).data);
  assert.match(log, /auth\.linked\.signin/);
  assert.match(log, /auth\.linked\.refused/);
  await admin.put('/api/settings/link', { remove: true });
  assert.equal((await (await fetch(`${base}/api/auth/linked`)).json()).kendra, null);
});

test('the passes used in the last minute go to the next version', async () => {
  const { app } = env;
  const state = app.handoff();
  assert.ok(Array.isArray(state.linked));
  app.resume();
});

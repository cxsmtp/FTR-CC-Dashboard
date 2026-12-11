import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { PACING_DEFAULTS, pacing } from '../core/src/cxone/client.js';
import { Semaphore } from '../core/src/ttl-cache.js';
import { client, start } from './helpers.js';

let env;
before(async () => {
  env = await start();
});
after(async () => {
  await env.close();
  fs.rmSync(env.dataDir, { recursive: true, force: true });
});

test('a queue whose limit changes while it runs: raised, those waiting go; lowered, the running finish first', async () => {
  const s = new Semaphore(4);
  let now = 0;
  let peak = 0;
  const job = () => s.run(async () => {
    now += 1;
    peak = Math.max(peak, now);
    await new Promise((r) => setTimeout(r, 15));
    now -= 1;
  });
  const first = Array.from({ length: 12 }, job);
  await new Promise((r) => setTimeout(r, 5));
  s.setLimit(1);
  peak = 0;
  await Promise.all(first);
  // The four already running finished; after them, one at a time.
  assert.ok(peak <= 4);
  peak = 0;
  await Promise.all(Array.from({ length: 6 }, job));
  assert.equal(peak, 1);
  peak = 0;
  const more = Array.from({ length: 12 }, job);
  s.setLimit(6);
  await Promise.all(more);
  assert.equal(peak, 6);
});

test('Settings → Checkmarx One: as before until an Admin sets it; Admins only; checked; in force at once; on record', async () => {
  const admin = await client(env.base, 'admin@t.example');
  const lead = await client(env.base, 'emea.lead@t.example');
  const seen = (await admin.get('/api/settings/cxone')).data;
  assert.equal(seen.set, false);
  assert.equal(seen.perConnection, PACING_DEFAULTS.perConnection);
  assert.equal(seen.pagesAtOnce, PACING_DEFAULTS.pagesAtOnce);
  assert.equal(seen.serverMax, PACING_DEFAULTS.serverMax);
  // Gentle until an Admin says otherwise: 6 / 1 / 12 (unless the variables set the first two).
  if (!process.env.CX_MAX_CONCURRENCY) assert.deepEqual([PACING_DEFAULTS.perConnection, PACING_DEFAULTS.pagesAtOnce, PACING_DEFAULTS.serverMax], [6, 1, 12]);
  assert.equal(seen.resumeReads, true);
  assert.equal((await lead.get('/api/settings/cxone')).status, 403);
  assert.equal((await lead.put('/api/settings/cxone', { perConnection: 2 })).status, 403);
  assert.equal((await admin.put('/api/settings/cxone', { perConnection: 0 })).status, 400);
  assert.equal((await admin.put('/api/settings/cxone', { pagesAtOnce: 9 })).status, 400);
  assert.equal((await admin.put('/api/settings/cxone', { perConnection: 6, serverMax: 4 })).status, 400);
  const set = await admin.put('/api/settings/cxone', { perConnection: 4, pagesAtOnce: 2, serverMax: 8, resumeReads: false });
  assert.equal(set.status, 200);
  assert.deepEqual({ perConnection: set.data.perConnection, pagesAtOnce: set.data.pagesAtOnce, serverMax: set.data.serverMax, resumeReads: set.data.resumeReads }, { perConnection: 4, pagesAtOnce: 2, serverMax: 8, resumeReads: false });
  // In force at once, for every connection.
  assert.deepEqual({ ...pacing }, { perConnection: 4, pagesAtOnce: 2, serverMax: 8 });
  const events = (await admin.get('/api/audit?limit=20')).data.events;
  assert.ok(events.some((e) => e.action === 'settings.cxone.pace' && /perConnection \d+ → 4/.test(e.target)));
  // Back to no cap for the whole server.
  assert.equal((await admin.put('/api/settings/cxone', { serverMax: 0 })).data.serverMax, 0);
  await admin.put('/api/settings/cxone', { perConnection: PACING_DEFAULTS.perConnection, pagesAtOnce: PACING_DEFAULTS.pagesAtOnce, serverMax: PACING_DEFAULTS.serverMax, resumeReads: true });
});

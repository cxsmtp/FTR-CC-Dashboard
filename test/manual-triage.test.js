import { test } from 'node:test';
import assert from 'node:assert/strict';

import { countersOf, manualTriage, seriesFor } from '../core/src/projections.js';
import { aheadSettings, trProjection } from '../core/public/calculator/model.js';
import { cleanTr } from '../core/public/calculator/profiles.js';

test('a scan summary says how its findings were triaged, per engine (Checkmarx One does not split states by severity)', () => {
  const c = countersOf({
    sastCounters: { severityCounters: [{ severity: 'HIGH', counter: 8 }, { severity: 'LOW', counter: 2 }], stateCounters: [{ state: 'TO_VERIFY', counter: 6 }, { state: 'CONFIRMED', counter: 1 }, { state: 'NOT_EXPLOITABLE', counter: 3 }] },
    scaCounters: { severityCounters: [{ severity: 'HIGH', counter: 4 }] },
  });
  assert.deepEqual(c.byEngine.SAST.states, { TO_VERIFY: 6, CONFIRMED: 1, NOT_EXPLOITABLE: 3 });
  assert.equal(c.byEngine.SCA.states, undefined);
});

// A project's weeks for one engine: open findings now High 8, Low 2.
const own = (states, engine = 'SAST') => ({ e: { [engine]: { t: { Critical: [0], High: [8], Medium: [0], Low: [2] }, f: {} } }, s: { [engine]: states }, scans: 1 });

test('triaged by hand: how many, by state, how many real, and spread over the open findings by severity', () => {
  const m = manualTriage([own({ TO_VERIFY: 6, CONFIRMED: 1, URGENT: 1, NOT_EXPLOITABLE: 1, PROPOSED_NOT_EXPLOITABLE: 1 }), own({ TO_VERIFY: 10 })]);
  assert.deepEqual([m.projects, m.open, m.triaged, m.real], [2, 20, 4, 2]);
  assert.deepEqual(m.byState, { CONFIRMED: 1, URGENT: 1, NOT_EXPLOITABLE: 1, PROPOSED_NOT_EXPLOITABLE: 1 });
  // 40% of the first project's findings were triaged: 40% of its 8 High and 2 Low.
  assert.deepEqual(m.bySeverity.High, { triaged: 3.2, real: 1.6 });
  assert.deepEqual(m.bySeverity.Low, { triaged: 0.8, real: 0.4 });
  // Only the engines counted; nothing said, nothing made up.
  assert.equal(manualTriage([own({ CONFIRMED: 5 }, 'KICS')], ['SAST', 'SCA']), null);
  assert.equal(manualTriage([{ e: own({}).e, scans: 1 }]), null);
});

test('a scope says what was triaged by hand in it; a saved backlog keeps it', () => {
  const read = { readAt: '2026-12-01T00:00:00Z', weeks: ['2026-12-01'], series: { a: own({ TO_VERIFY: 5, CONFIRMED: 5 }), b: own({ TO_VERIFY: 10 }) } };
  assert.equal(seriesFor(read, ['a']).totals.meta.manual.triaged, 5);
  assert.equal(seriesFor(read, ['b']).totals.meta.manual.triaged, 0);
  const kept = cleanTr({ totals: seriesFor(read, ['a', 'b']).totals, fixed: seriesFor(read, ['a', 'b']).fixed, manualTriage: 'exclude' });
  assert.equal(kept.totals.meta.manual.triaged, 5);
  assert.equal(kept.manualTriage, 'exclude');
  assert.equal(cleanTr({}).manualTriage, 'ai');
});

test('triage them again with AI (as today), or leave their triage out: those found real are still remediated', () => {
  const analysis = {
    perSeverity: { Critical: { current: 0, arrivals: 0 }, High: { current: 100, arrivals: 0 }, Medium: { current: 0, arrivals: 0 }, Low: { current: 0, arrivals: 0 } },
    manual: { projects: 1, open: 100, triaged: 40, real: 10, byState: { CONFIRMED: 10, NOT_EXPLOITABLE: 30 }, bySeverity: { Critical: { triaged: 0, real: 0 }, High: { triaged: 40, real: 10 }, Medium: { triaged: 0, real: 0 }, Low: { triaged: 0, real: 0 } } },
  };
  const plan = { includeFuture: false, triageCost: { High: 1 }, remediationCost: { High: 3 }, fpPercent: { High: 50 } };
  const ai = trProjection(analysis, plan);
  assert.equal(ai.rows.High.toTriage, 100);
  assert.equal(ai.rows.High.truePositives, 50);
  assert.equal(ai.manual.mode, 'ai');
  const out = trProjection(analysis, { ...plan, manualTriage: 'exclude' });
  assert.equal(out.manual.mode, 'exclude');
  // 60 left to triage; half of them real (30), plus the 10 people confirmed: 40 to remediate.
  assert.equal(out.rows.High.toTriage, 60);
  assert.equal(out.rows.High.truePositives, 40);
  assert.equal(out.rows.High.credits, 60 * 1 + 40 * 3);
  assert.equal(out.totals.handTriaged, 40);
  // Half the backlog chosen: half of what was triaged by hand is left out.
  assert.equal(trProjection(analysis, { ...plan, manualTriage: 'exclude', selected: { High: 50 } }).rows.High.handTriaged, 20);
  // Nothing triaged by hand: the same figures either way.
  const plain = { ...analysis, manual: null };
  assert.equal(trProjection(plain, { ...plan, manualTriage: 'exclude' }).totals.credits, trProjection(plain, plan).totals.credits);
  assert.equal(aheadSettings({ manualTriage: 'nonsense' }).manualTriage, 'ai');
});

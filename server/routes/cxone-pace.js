import { PACING_DEFAULTS, pacing, serverLoad, setPacing } from '../../core/src/cxone/client.js';
import { fail } from '../store.js';

/**
 * How hard reading a tenant presses on Checkmarx One (Settings → Checkmarx One): calls at once per person's
 * connection, pages of one list at once, a cap for the whole server, and whether a read cut off by a restart starts
 * again by itself. Applied at once, to reads already running too; nothing changes until an Admin sets it (until then
 * the CX_MAX_CONCURRENCY and CX_PAGES_AT_ONCE variables, or the built-in values, hold).
 *
 * Part of the app (server/app.js), which calls it with `d`: what the app holds (its stores, guards and helpers).
 */
export function registerCxonePace(d) {
  const { perm, r, record, settings } = d;
  const kept = () => settings.value.cxonePace ?? {};
  /** Whether a read cut off by a restart (an update, a crash) starts again by itself: yes until an Admin says no. */
  const resumeReads = () => kept().resumeReads !== false;
  // What the Admin set, in force from the start (a new version takes it from the settings, as it is kept there).
  setPacing(kept());

  const view = () => ({ ...pacing, resumeReads: resumeReads(), defaults: PACING_DEFAULTS, set: Boolean(settings.value.cxonePace), load: serverLoad() });
  r('GET', '/api/settings/cxone', perm('settings.manage'), () => view());
  r('PUT', '/api/settings/cxone', perm('settings.manage'), (req, ctx, body) => {
    const num = (v, min, max, what) => {
      if (v === undefined) return undefined;
      const n = Number(v);
      if (!Number.isInteger(n) || n < min || n > max) throw fail(400, `${what}: a whole number from ${min} to ${max}.`);
      return n;
    };
    const before = { ...pacing, resumeReads: resumeReads() };
    const next = { ...before };
    if (body?.perConnection !== undefined) next.perConnection = num(body.perConnection, 1, 64, 'Calls at once, per person');
    if (body?.pagesAtOnce !== undefined) next.pagesAtOnce = num(body.pagesAtOnce, 1, 8, 'Pages of one list at once');
    if (body?.serverMax !== undefined) next.serverMax = num(body.serverMax, 0, 500, 'Calls at once, whole server (0: no cap)');
    if (body?.resumeReads !== undefined) next.resumeReads = body.resumeReads === true;
    if (next.serverMax && next.serverMax < next.perConnection) throw fail(400, 'The whole server’s cap cannot be lower than one person’s: raise it, or lower the calls per person.');
    settings.value.cxonePace = { perConnection: next.perConnection, pagesAtOnce: next.pagesAtOnce, serverMax: next.serverMax, resumeReads: next.resumeReads };
    settings.save();
    setPacing(settings.value.cxonePace);
    const changes = Object.keys(next).filter((k) => next[k] !== before[k]).map((k) => `${k} ${before[k]} → ${next[k]}`);
    record(ctx, req, 'settings.cxone.pace', changes.join('; ') || 'unchanged', settings.value.cxonePace);
    return view();
  });
  return { resumeReads };
}

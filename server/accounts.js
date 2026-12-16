/**
 * Accounts (the calculator's customers) and their projection reports, kept for everyone.
 *
 * Each account is exactly a Cx Credits Calculator customer (core/public/calculator/profiles.js: its
 * projections, scope and settings, cleaned by the calculator’s own cleaners) plus what the command center adds:
 *   teamId          the team (region) it belongs to: everyone in that team may work on it
 *   ownerId         the Sales Engineer accountable for it
 *   salesforceUrl   the Salesforce opportunity or account it is for: required before a report can be made
 *   primaryReportId the report that stands for the account on the dashboards (else its latest)
 *
 * Each report is exactly a calculator report (newReport: its figures, total and bundles worked out again on the
 * server) plus who made it, for which team and Salesforce record, and whether and when it was shared with the
 * customer.
 */
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';

import { impactSettings } from '../core/public/calculator/model.js';
import { MAX_PROFILES, migrate, newProfile, newReport, patchProfile, reportMeta, summary } from '../core/public/calculator/profiles.js';
import { Collection, fail } from './store.js';

const SF_ID = /^(001|006)[A-Za-z0-9]{12}(?:[A-Za-z0-9]{3})?$/;
export const DEFAULT_SALESFORCE_HOSTS = ['salesforce.com', 'force.com'];

/**
 * A Salesforce link to an opportunity or an account: https on a Salesforce host (or one the Admin allows), with
 * the record's id in it (001… account, 006… opportunity). Returns { url, kind, recordId } or throws.
 */
/** The three letters Salesforce adds to a 15-character id (its case, in code): an 18-character id must end in them. */
/** The addresses a report was shared with: one or more emails (comma, semicolon or space between); a wrong one is refused. */
export function sharedEmails(value) {
  const list = (Array.isArray(value) ? value : String(value ?? '').split(/[\s,;]+/)).map((x) => String(x).trim().toLowerCase()).filter(Boolean);
  for (const e of list) if (e.length > 254 || !/^[^\s@<>()",;]+@[^\s@<>()",;]+\.[a-z]{2,}$/i.test(e)) throw fail(400, `${e} is not an email address.`);
  return [...new Set(list)].slice(0, 10);
}

/** An account's team and contacts: who works on it on our side and whom to write to at the customer. Up to 60, one per email. */
export function cleanContacts(value) {
  if (!Array.isArray(value)) throw fail(400, 'Give the contacts as a list.');
  const text = (x, max) => String(x ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max);
  const seen = new Set();
  const out = [];
  for (const c of value) {
    const [email] = sharedEmails(c?.email);
    if (!email) throw fail(400, 'Every contact needs an email address.');
    if (seen.has(email)) continue;
    seen.add(email);
    out.push({ email, name: text(c?.name, 80), role: text(c?.role, 60), side: c?.side === 'us' ? 'us' : 'customer' });
  }
  if (out.length > 60) throw fail(400, 'An opportunity keeps up to 60 contacts.');
  return out;
}

export function sfChecksum(id15) {
  const map = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ012345';
  let out = '';
  for (let block = 0; block < 3; block++) {
    let n = 0;
    for (let i = 0; i < 5; i++) if (/[A-Z]/.test(id15[block * 5 + i])) n |= 1 << i;
    out += map[n];
  }
  return out;
}
export function checkSalesforceUrl(value, hosts = DEFAULT_SALESFORCE_HOSTS) {
  const textValue = String(value ?? '').trim();
  if (!textValue) throw fail(400, 'Give the Salesforce opportunity or account link: it is required for every opportunity.');
  let url;
  try {
    url = new URL(textValue);
  } catch {
    throw fail(400, 'That is not a link: copy it from the address bar of the opportunity or account in Salesforce.');
  }
  const host = url.hostname.toLowerCase();
  if (url.protocol !== 'https:' || url.username || url.password || !hosts.some((h) => host === h || host.endsWith(`.${h}`))) {
    throw fail(400, `Give a https link to Salesforce (${hosts.join(', ')}).`);
  }
  // What the link is to: the object in a Lightning link (/lightning/r/Opportunity/006…/view) and the record's prefix
  // (006 an opportunity, 001 an account) must agree; a contact, lead or anything else is not taken.
  const parts = url.pathname.split('/').filter(Boolean);
  const recordId = parts.find((p) => SF_ID.test(p)) ?? '';
  const object = (parts[parts.indexOf('r') + 1] ?? '').toLowerCase();
  const byPrefix = recordId.startsWith('006') ? 'opportunity' : recordId.startsWith('001') ? 'account' : '';
  const byObject = parts.includes('r') ? ({ opportunity: 'opportunity', account: 'account' })[object] ?? 'other' : '';
  if (recordId.length === 18 && sfChecksum(recordId.slice(0, 15)) !== recordId.slice(15)) throw fail(400, `The record id in that link (${recordId}) is not a whole Salesforce id: copy the link again from the address bar.`);
  if (!recordId || !byPrefix || (byObject && byObject !== byPrefix)) throw fail(400, 'That link is not to an opportunity or an account: open the opportunity (006\u2026) or the account (001\u2026) in Salesforce and copy its link from the address bar.');
  const kind = byPrefix;
  url.hash = '';
  return { url: url.toString().slice(0, 600), kind, recordId };
}

const accountMeta = (a) => ({
  ...summary(migrate(a)),
  teamId: a.teamId ?? null,
  ownerId: a.ownerId ?? null,
  // The account manager (Sales) on the customer: one of the people in a Sales role, or none.
  accountManagerId: a.accountManagerId ?? null,
  createdById: a.createdById ?? null,
  salesforceUrl: a.salesforceUrl ?? '',
  salesforceKind: a.salesforceKind ?? '',
  salesforceId: a.salesforceId ?? '',
  primaryReportId: a.primaryReportId ?? null,
  impactEnabled: Boolean(a.impactEnabled),
  muted: Boolean(a.muted),
  mutedAt: a.mutedAt ?? null,
  mutedById: a.mutedById ?? null,
  cxone: a.cxone ? { tenant: a.cxone.tenant, baseUrl: a.cxone.baseUrl, savedBy: a.cxone.savedBy, savedAt: a.cxone.savedAt, lastReadAt: a.cxone.lastReadAt ?? null } : null,
  soldCredits: (a.sales ?? []).reduce((n, x) => n + (Number(x.credits) || 0), 0),
  salesCount: (a.sales ?? []).length,
  lastSaleAt: (a.sales ?? []).map((x) => x.date).sort().at(-1) ?? null,
  impactCurrencyConfirmed: Boolean(a.impactCurrencyConfirmed),
  industry: a.industry ?? '',
  publishedAt: a.publishedAt ?? null,
  pendingSince: a.pendingSince ?? null,
});

/**
 * An account's name, tidied as it is entered: spaces trimmed and single, and a word typed all in lower case written as a
 * name is (tata motors → Tata Motors). A short lower-case word with no vowel is taken for an abbreviation (hdfc → HDFC).
 * A word typed with any capital is kept as typed (ENBD, MAQTA, eBay), as are words with digits and the small joining words.
 */
const JOINING = new Set(['of', 'and', 'the', 'for', 'de', 'du', 'des', 'la', 'le', 'les', 'van', 'von', 'der', 'den', 'da', 'di', 'y', 'e', 'et', 'und', 'al', 'el', 'bin', 'at', 'on', 'in', 'to']);
/** Words with a usual spelling of their own, whatever the rules below would make of them. */
const SPELLED = { ltd: 'Ltd', pvt: 'Pvt', st: 'St', mt: 'Mt', mr: 'Mr', dr: 'Dr', inc: 'Inc', co: 'Co', corp: 'Corp', gmbh: 'GmbH', llc: 'LLC', plc: 'PLC', llp: 'LLP', bv: 'BV', nv: 'NV', sa: 'SA', ag: 'AG', spa: 'SpA', srl: 'Srl', pty: 'Pty', bhd: 'Bhd', sdn: 'Sdn', mf: 'MF', it: 'IT' };
export function tidyName(value) {
  const clean = String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120);
  let first = true;
  return clean.replace(/[^\s\-/&()]+/g, (word) => {
    const atStart = first;
    first = false;
    if (/\p{Lu}/u.test(word) || /\d/.test(word) || !/^\p{Ll}+[.'’]?\p{Ll}*\.?$/u.test(word)) return word;
    const bare = word.replace(/\.$/, '');
    if (SPELLED[bare]) return SPELLED[bare] + word.slice(bare.length);
    if (!atStart && JOINING.has(word)) return word;
    if (word.length <= 4 && !/[aeiouyàâäéèêëïîôöùûüÿæœ]/.test(word)) return word.toUpperCase();
    return word.charAt(0).toUpperCase() + word.slice(1);
  });
}
/** Two names that are the same account, however typed: letters and digits only, in lower case. */
export const nameKey = (name) => String(name ?? '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');

/** Something to calculate with: a backlog read or uploaded, Fusion projects, code counted, or a report. */
export const hasProjection = (a) => Boolean(a?.tr?.totals || a?.fusion?.projects?.length || a?.fusionNew?.projects?.length);
/** How long an account started and left with nothing to calculate is kept before it is discarded. */
export const PENDING_MS = 24 * 60 * 60 * 1000;

const reportIndex = (r) => ({
  ...reportMeta(r),
  teamId: r.teamId ?? null,
  createdById: r.createdById ?? null,
  ownerId: r.ownerId ?? null,
  salesforceUrl: r.salesforceUrl ?? '',
  salesforceKind: r.salesforceKind ?? '',
  sharedAt: r.sharedAt ?? null,
  sharedById: r.sharedById ?? null,
  sharedNote: r.sharedNote ?? '',
  sharedWith: Array.isArray(r.sharedWith) ? r.sharedWith : [],
  source: r.source ?? 'calculator',
  sentTotal: r.sentTotal ?? null,
  changes: r.changes ?? [],
  customerNote: r.customerNote ?? '',
});

/**
 * Who is looking, for the request being answered ({ id, admin }; nothing for the server's own work). An account is a
 * draft until its first report: then only its accountable SE, whoever made it, and Admins see it.
 */
export const viewing = new AsyncLocalStorage();

/**
 * For the start: `seen` is told each account and report as the start checks that it can be read (server/recover.js)
 * and keeps of it what the lists keep, so `new Accounts(dataDir, known)` does not read every file a second time.
 */
export function startIndex() {
  const known = { accounts: new Map(), reports: new Map() };
  const meta = { accounts: accountMeta, reports: reportIndex };
  const seen = (rel, record) => {
    const [dir, name] = String(rel).split('/');
    if (known[dir] && name) known[dir].set(name, record?.id ? [record.id, meta[dir](record)] : [null, null]);
  };
  return { known, seen };
}

export class Accounts {
  constructor(dataDir, known = null) {
    this.accounts = new Collection(path.join(dataDir, 'accounts'), accountMeta, known?.accounts);
    this.reports = new Collection(path.join(dataDir, 'reports'), reportIndex, known?.reports);
  }

  // ---- Accounts ---------------------------------------------------------------------------------

  /**
   * Published: an account that has had a report (it stays so if its reports are deleted). The others are drafts.
   * Worked out once for each state of the accounts and reports (it was once a request: a walk over all of both).
   */
  #published = { at: '', set: null };
  published() {
    const at = `${this.accounts.version}:${this.reports.version}`;
    if (this.#published.at !== at) {
      const out = new Set(this.reports.list().map((r) => r.customerId));
      for (const a of this.accounts.list()) if (a.publishedAt) out.add(a.id);
      this.#published = { at, set: out };
    }
    return this.#published.set;
  }
  /** A draft, and the person looking is neither its SE, nor who made it, nor an Admin. */
  hiddenFrom(meta, published = null, { listing = false } = {}) {
    const v = viewing.getStore();
    // Started but not made yet (no projection): its maker's alone, and listed only in the calculator they work in.
    if (meta.pendingSince) return !v || (meta.ownerId !== v.id && meta.createdById !== v.id && !(v.admin && !listing)) || (listing && !v.calc);
    if (!v || v.admin || meta.ownerId === v.id || meta.createdById === v.id) return false;
    return !(published ?? this.published()).has(meta.id);
  }
  isDraft(id) {
    return !this.accounts.meta(id)?.publishedAt && !this.published().has(id);
  }
  /** The indicative triage & remediation estimate kept with an account whose code was only counted (or none: null). */
  setEstimate(id, teamIds, estimate) {
    const account = this.get(id, teamIds);
    return this.accounts.put({ ...account, estimate: estimate ?? null, ...(estimate?.industry ? { industry: estimate.industry } : {}), updatedAt: new Date().toISOString() });
  }
  /** Its calculator was filled from this report: said, so it is not offered again until either changes. */
  markLoaded(id, reportId, at) {
    const account = this.accounts.get(id);
    if (account) this.accounts.put({ ...account, loadedFrom: { reportId, at }, updatedAt: at });
  }
  /** Back to a draft (the Admin's cleanse with its reports): its SE's and the Admins' again. */
  unpublish(id) {
    const account = this.accounts.get(id);
    if (account) this.accounts.put({ ...account, publishedAt: null });
  }
  list(teamIds) {
    const published = this.published();
    return this.accounts.list().filter((a) => teamIds.has(a.teamId) && !this.hiddenFrom(a, published, { listing: true })).map((a) => (published.has(a.id) ? a : { ...a, draft: true }));
  }
  /** An account in one of the teams given, or 404 (another team's account is not said to exist; a draft is its SE's). */
  get(id, teamIds) {
    const meta = this.accounts.meta(id);
    if (!meta || !teamIds.has(meta.teamId)) throw fail(404, 'That opportunity no longer exists, or is not in a team you work in.');
    if (this.hiddenFrom(meta)) throw fail(404, meta.pendingSince ? 'That opportunity is not made yet: it is kept once it has its Salesforce link and a projection.' : 'That opportunity is still being prepared by its Sales Engineer: it shows here once a report is generated for it.');
    return migrate(this.accounts.get(id));
  }
  /**
   * The account already on this Salesforce opportunity or account, other than `exceptId`, or null: one account per
   * record. Ids are compared by their first 15 characters (the 18-character form adds only a checksum). Every team's
   * accounts are looked at, drafts and those being started included.
   */
  usingSalesforce(recordId, exceptId = '') {
    const key = String(recordId ?? '').slice(0, 15);
    if (key.length < 15) return null;
    return this.accounts.list().find((m) => m.id !== exceptId && String(m.salesforceId ?? '').slice(0, 15) === key) ?? null;
  }
  /** Refused when another account already has this Salesforce record; the error carries that account (`taken`). */
  needUnusedSalesforce(salesforce, exceptId = '') {
    const other = this.usingSalesforce(salesforce?.recordId, exceptId);
    if (other) throw Object.assign(fail(409, `${other.name} already has this Salesforce ${salesforce.kind === 'opportunity' ? 'opportunity' : 'account'} (${salesforce.recordId}): each Salesforce opportunity or account link belongs to one opportunity here. Open that opportunity instead.`), { taken: other });
  }
  /** Started, with its Salesforce link: kept for its maker alone until it has a projection (then it is made). */
  start({ name, teamId, user, impact = {}, salesforce }) {
    this.needUnusedSalesforce(salesforce);
    const a = this.create({ name: tidyName(name), teamId, user, impact });
    return this.accounts.put({ ...this.accounts.get(a.id), salesforceUrl: salesforce.url, salesforceKind: salesforce.kind, salesforceId: salesforce.recordId, pendingSince: new Date().toISOString() });
  }
  /** Started more than a day ago and still with nothing to calculate: discarded. Returns those removed. */
  discardStale(now = Date.now()) {
    const out = [];
    for (const meta of this.accounts.list()) {
      if (!meta.pendingSince || now - Date.parse(meta.pendingSince) < PENDING_MS) continue;
      const a = this.accounts.get(meta.id);
      if (!a || hasProjection(a) || this.reports.list().some((x) => x.customerId === meta.id)) continue;
      try {
        this.accounts.remove(meta.id);
        out.push({ id: meta.id, name: meta.name, teamId: meta.teamId, ownerId: meta.ownerId, since: meta.pendingSince });
      } catch {}
    }
    return out;
  }
  create({ name, teamId, user, impact = {} }) {
    if (this.accounts.list().filter((a) => a.teamId === teamId).length >= MAX_PROFILES * 10) throw fail(409, 'This team has too many accounts: delete some first.');
    const profile = newProfile({ name, by: user.name, impact });
    const account = { ...profile, teamId, ownerId: user.id, createdById: user.id, salesforceUrl: '', salesforceKind: '', salesforceId: '', primaryReportId: null };
    return this.accounts.put(account);
  }
  update(id, teamIds, patch, user) {
    const current = this.get(id, teamIds);
    const next = patchProfile(current, patch.name !== undefined ? { ...patch, name: tidyName(patch.name) || current.name } : patch, user.name);
    // Its first projection: the account is made (still a draft, its SE's, until a report).
    if (next.pendingSince && hasProjection(next)) next.pendingSince = null;
    return this.accounts.put(next);
  }
  setDetails(id, teamIds, { salesforceUrl, ownerId, accountManagerId, teamId, name, impactEnabled, impactCurrency, contacts, industry }, hosts, { impactBase = null } = {}) {
    const account = this.get(id, teamIds);
    // Impact (beta): the soft savings in the report, off until the SE turns it on and confirms the currency.
    if (impactCurrency !== undefined) {
      const cur = String(impactCurrency).toUpperCase();
      if (!/^[A-Z]{3}$/.test(cur)) throw fail(400, 'Choose a currency.');
      // The first time: what the account does not say yet comes from the SE's own figures (Your profile).
      // Before it was ever confirmed the account holds only defaults: the SE's own figures (Your profile) replace them.
      const own = !account.impactCurrencyConfirmed && impactBase ? Object.fromEntries(Object.entries(impactBase).filter(([k, v]) => v !== undefined && v !== null && v !== '' && k !== 'currency')) : {};
      account.impact = impactSettings({ ...account.impact, ...own, currency: cur });
      account.impactCurrencyConfirmed = true;
    }
    if (impactEnabled !== undefined) {
      if (impactEnabled && !account.impactCurrencyConfirmed) throw fail(409, 'Confirm the currency for this opportunity first.');
      account.impactEnabled = Boolean(impactEnabled);
    }
    if (salesforceUrl !== undefined) {
      const sf = checkSalesforceUrl(salesforceUrl, hosts);
      // A link already this account's stays (even if another account had it before uniqueness was asked for).
      if (String(sf.recordId).slice(0, 15) !== String(account.salesforceId ?? '').slice(0, 15)) this.needUnusedSalesforce(sf, id);
      Object.assign(account, { salesforceUrl: sf.url, salesforceKind: sf.kind, salesforceId: sf.recordId });
    }
    if (contacts !== undefined) account.contacts = cleanContacts(contacts);
    if (industry !== undefined) account.industry = String(industry ?? '').slice(0, 60);
    if (ownerId !== undefined) account.ownerId = ownerId;
    if (accountManagerId !== undefined) account.accountManagerId = accountManagerId || null;
    if (teamId !== undefined) {
      account.teamId = teamId;
      for (const r of this.reports.list().filter((x) => x.customerId === id)) {
        const full = this.reports.get(r.id);
        if (full) this.reports.put({ ...full, teamId });
      }
    }
    if (name !== undefined && String(name).trim()) account.name = tidyName(name);
    account.updatedAt = new Date().toISOString();
    return this.accounts.put(account);
  }
  remove(id, teamIds) {
    this.get(id, teamIds);
    for (const r of this.reports.list().filter((x) => x.customerId === id)) this.reports.remove(r.id);
    this.accounts.remove(id);
  }

  // ---- The account's Checkmarx One key, kept sealed so its projection can be refreshed in one click -------------------
  saveCxone(id, teamIds, { sealedKey, connection, user }) {
    const account = this.get(id, teamIds);
    account.cxone = { sealedKey, tenant: connection.tenant, baseUrl: connection.baseUrl, iamUrl: connection.iamUrl, savedBy: user.name, savedById: user.id, savedAt: new Date().toISOString(), lastReadAt: account.cxone?.lastReadAt ?? null };
    return this.accounts.put(account);
  }
  /** The sealed key and where it connects: for the server only, never a browser. */
  cxoneOf(id, teamIds) {
    return this.get(id, teamIds).cxone ?? null;
  }
  forgetCxone(id, teamIds) {
    const account = this.get(id, teamIds);
    delete account.cxone;
    return this.accounts.put(account);
  }
  markRead(id) {
    const account = this.accounts.get(id);
    if (account?.cxone) this.accounts.put({ ...account, cxone: { ...account.cxone, lastReadAt: new Date().toISOString() } });
  }

  /** A report with the customer's own numbers, recorded as theirs. */
  addCustomerReport({ customerId, data, user, note, sentTotal, changes }, teamIds) {
    const report = this.addReport({ customerId, data, user }, teamIds);
    const full = this.reports.get(report.id);
    return this.reports.put({ ...full, source: 'customer', customerNote: String(note ?? '').slice(0, 300), sentTotal: Number.isFinite(sentTotal) ? sentTotal : null, changes: (changes ?? []).slice(0, 60).map((c) => String(c).slice(0, 200)) });
  }

  /** A report made earlier (a quote already given), brought in: its own figures, its own date. */
  addPreviousReport({ customerId, data, user, madeAt, note }, teamIds) {
    const report = this.addReport({ customerId, data, user }, teamIds);
    const full = this.reports.get(report.id);
    const when = Date.parse(madeAt);
    const created = Number.isFinite(when) && when <= Date.now() ? new Date(when).toISOString() : full.createdAt;
    return this.reports.put({ ...full, source: 'previous', createdAt: created, importedAt: new Date().toISOString(), customerNote: String(note ?? '').slice(0, 300) });
  }

  // ---- Credits sold: one or many sales per account, against its projection --------------------------------------
  addSale(id, teamIds, { credits, date, reference = '', note = '', reportId = null, opportunityUrl = '' }, user, hosts) {
    const account = this.get(id, teamIds);
    // A sale is against an opportunity: the one given, else the account's own link when it is an opportunity.
    const given = String(opportunityUrl ?? '').trim();
    if (!given && account.salesforceKind !== 'opportunity') throw fail(400, 'Give the Salesforce opportunity link of this sale: this opportunity\u2019s own link is to the Salesforce account, not an opportunity.');
    const opp = checkSalesforceUrl(given || account.salesforceUrl, hosts);
    if (opp.kind !== 'opportunity') throw fail(400, 'That is a link to an account: a sale needs the opportunity (006\u2026) it was won on.');
    const n = Number(credits);
    if (!Number.isFinite(n) || n <= 0 || n > 1e10) throw fail(400, 'Give the credits sold: a number above zero.');
    const day = String(date ?? '').slice(0, 10) || new Date().toISOString().slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isFinite(Date.parse(day))) throw fail(400, 'Give the date of the sale.');
    if (Date.parse(day) > Date.now() + 86400e3) throw fail(400, 'A sale cannot be in the future.');
    if (reportId) {
      const r = this.reports.meta(reportId);
      if (!r || r.customerId !== id) throw fail(400, 'That report is not one of this opportunity\u2019s.');
    }
    const plain = (v, max) => String(v ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max);
    const sale = { id: randomUUID(), credits: Math.round(n), date: day, opportunityUrl: opp.url, opportunityId: opp.recordId, reference: plain(reference, 120), note: plain(note, 300), reportId: reportId || null, byId: user.id, by: user.name, at: new Date().toISOString() };
    account.sales = [...(account.sales ?? []), sale].slice(-500);
    this.accounts.put(account);
    return sale;
  }
  removeSale(id, teamIds, saleId, { user, any }) {
    const account = this.get(id, teamIds);
    const sale = (account.sales ?? []).find((x) => x.id === saleId);
    if (!sale) throw fail(404, 'That sale is no longer recorded.');
    if (!any && sale.byId !== user.id) throw fail(403, 'You can remove only the sales you recorded.');
    account.sales = account.sales.filter((x) => x.id !== saleId);
    this.accounts.put(account);
    return sale;
  }

  // ---- Reports ----------------------------------------------------------------------------------

  /** The reports newest first, sorted once for each state of the reports (the callers only filter it: never changed). */
  #newestFirst = { at: -1, list: [] };
  reportsOf(teamIds, customerId = '') {
    if (this.#newestFirst.at !== this.reports.version) {
      const list = this.reports.list().sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
      this.#newestFirst = { at: this.reports.version, list };
    }
    return this.#newestFirst.list.filter((r) => teamIds.has(r.teamId) && (!customerId || r.customerId === customerId));
  }
  report(id, teamIds) {
    const meta = this.reports.meta(id);
    if (!meta || !teamIds.has(meta.teamId)) throw fail(404, 'That report no longer exists, or is not in a team you work in.');
    return this.reports.get(id);
  }
  /** A report for an account: refused until the account has its Salesforce link. */
  addReport({ customerId, data, user }, teamIds) {
    const account = this.get(customerId, teamIds);
    if (!account.salesforceUrl) throw fail(409, 'Add the Salesforce opportunity or account link for this opportunity first (at the top of the page): every report must be tied to one.');
    const report = newReport({ customerId: account.id, customer: account.name, by: user.name, data });
    if (!account.publishedAt || account.pendingSince) this.accounts.put({ ...this.accounts.get(account.id), publishedAt: account.publishedAt ?? new Date().toISOString(), pendingSince: null });
    Object.assign(report, { teamId: account.teamId, createdById: user.id, ownerId: account.ownerId, salesforceUrl: account.salesforceUrl, salesforceKind: account.salesforceKind, sharedAt: null, sharedById: null, sharedNote: '' });
    return this.reports.put(report);
  }
  /**
   * Shared with the customer: with whom (their email addresses, required), or not any more. `fromCustomer`: the
   * customer sent it back themselves (their own version), so no address is asked.
   */
  markShared(id, teamIds, { shared, note = '', sharedWith = '', fromCustomer = false }, user) {
    const report = this.report(id, teamIds);
    if (shared) {
      const emails = sharedEmails(sharedWith);
      if (!emails.length && !fromCustomer) throw fail(400, 'Give the email address of whom it was shared with.');
      Object.assign(report, { sharedAt: new Date().toISOString(), sharedById: user.id, sharedWith: emails, sharedNote: String(note ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 300) });
    } else Object.assign(report, { sharedAt: null, sharedById: null, sharedWith: [], sharedNote: '' });
    return this.reports.put(report);
  }
  /** Left out of the forecast (the dashboards), or back in. */
  setMuted(id, teamIds, muted, user) {
    const account = this.get(id, teamIds);
    if (muted) Object.assign(account, { muted: true, mutedAt: new Date().toISOString(), mutedById: user.id });
    else Object.assign(account, { muted: false, mutedAt: null, mutedById: null });
    return this.accounts.put(account);
  }
  setPrimary(customerId, reportId, teamIds) {
    const account = this.get(customerId, teamIds);
    if (reportId) {
      const r = this.reports.meta(reportId);
      if (!r || r.customerId !== customerId) throw fail(400, 'That report is not one of this opportunity’s.');
    }
    account.primaryReportId = reportId || null;
    return this.accounts.put(account);
  }
  removeReport(id, teamIds) {
    const report = this.report(id, teamIds);
    this.reports.remove(id);
    const account = this.accounts.get(report.customerId);
    if (account?.primaryReportId === id) this.accounts.put({ ...account, primaryReportId: null });
    return report;
  }

  /** The report standing for an account: the one marked primary, else the latest. */
  primaryOf(accountMeta) {
    const own = this.reports.list().filter((r) => r.customerId === accountMeta.id);
    const marked = accountMeta.primaryReportId ? own.find((r) => r.id === accountMeta.primaryReportId) : null;
    if (marked) return { report: marked, how: 'marked' };
    const latest = own.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))[0];
    return latest ? { report: latest, how: 'latest' } : { report: null, how: 'none' };
  }
}

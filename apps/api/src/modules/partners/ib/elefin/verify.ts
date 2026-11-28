// Verifying referred traders with the partner's Elefin key. Elefin shares no email and no
// MT5 login in its client data, so the only join is its lookup: "is this email one of my
// clients?" (GET /clients/lookup?email=, exact match). We ask with the trader's own
// TRADElogs email, and only once they have confirmed it.
//
// The answer is kept as a trader-level ClientVerification row (no account attached):
//   broker "elefin", method "elefin_api", status VERIFIED / NOT_FOUND,
//   signal elefin-active | elefin-suspended | elefin-inactive | elefin-none,
//   ibAccountId "elefin-client:<client_id>" (the Elefin record that proved it),
//   brokerEmail = the email we asked about, checkedAt = when.
// Package access already counts any VERIFIED row of the partner (access.service), and
// verifyAccount marks the trader's Elefin accounts VERIFIED from it (method
// "elefin_email"). Other sources are untouched: list/postback matches are recomputed
// from IbAccount on every check, and admin decisions (method "manual") always stick —
// so "Elefin says no" never revokes a verification Elefin didn't give.
import { prisma } from '@tradinjournal/db';
import { env } from '@tradinjournal/config';
import { logger } from '@tradinjournal/logger';
import { decryptSecret } from '../../../../lib/secrets.js';
import { verifyUser } from '../ib.service.js';
import { recomputeUser } from '../access.service.js';
import { logEvent } from '../events.js';
import { getProgramSettings } from '../settings.js';
import { firstName } from '../../partner.logic.js';
import { baseUrlAllowed, ELEFIN_LIMITS, ELEFIN_PATHS } from './config.js';
import { ElefinClient, ElefinError } from './client.js';
import { lookupData, type ElefinClientStatus } from './schema.js';
import { elefinConfigOf, isElefinConnected, statusOf, type RosterEntry } from './store.js';

export const ELEFIN_BROKER = 'elefin';
export const ELEFIN_METHOD = 'elefin_api';
const REF_PREFIX = 'elefin-client:';
export const clientRef = (id: number | string) => `${REF_PREFIX}${id}`;
export const clientIdOfRef = (ref: string | null | undefined): string | null => (ref?.startsWith(REF_PREFIX) ? ref.slice(REF_PREFIX.length) : null);
export const HELD_SIGNALS = ['elefin-suspended', 'elefin-inactive'] as const;

/** Where the trader-level row lives: no account attached. */
const personWhere = (userId: string, partnerId: string) =>
  ({ userId, partnerId, broker: ELEFIN_BROKER, brokerAccountId: null, externalAccountId: null });

export type ElefinFact =
  | { affiliated: false }
  | { affiliated: true; clientId: number | string; status: ElefinClientStatus };

/** What Elefin's answer means for the trader. Pure. */
export function decideElefin(fact: ElefinFact, partnerName: string): { status: 'VERIFIED' | 'NOT_FOUND'; signal: string; reason: string | null; ibAccountId: string | null } {
  if (!fact.affiliated) {
    return {
      status: 'NOT_FOUND', signal: 'elefin-none', ibAccountId: null,
      reason: `Elefin doesn’t list your email under ${partnerName}. Open your Elefin account through ${partnerName}’s link, with the same email you use here.`,
    };
  }
  if (fact.status === 'active') return { status: 'VERIFIED', signal: 'elefin-active', reason: null, ibAccountId: clientRef(fact.clientId) };
  return {
    status: 'NOT_FOUND', signal: `elefin-${fact.status}`, ibAccountId: clientRef(fact.clientId),
    reason: `You’re ${partnerName}’s Elefin client, but Elefin shows your account as ${fact.status}. Perks return once it’s active again.`,
  };
}

/** The trader-level row (oldest wins; a duplicate from a race is removed). */
export async function personRow(userId: string, partnerId: string) {
  const rows = await prisma.clientVerification.findMany({ where: personWhere(userId, partnerId), orderBy: { createdAt: 'asc' } });
  if (rows.length > 1) await prisma.clientVerification.deleteMany({ where: { id: { in: rows.slice(1).map(r => r.id) } } });
  return rows[0] ?? null;
}

export type Change = 'verified' | 'unverified' | null;

/**
 * Records Elefin's answer for one trader and, when it changed, re-checks their accounts
 * and access. Admin decisions on the row are left alone.
 */
export async function applyFact(
  t: { userId: string; partnerId: string; partnerName: string; email: string | null },
  fact: ElefinFact, now = new Date(),
): Promise<Change> {
  const prev = await personRow(t.userId, t.partnerId);
  if (prev?.method === 'manual') return null;
  const d = decideElefin(fact, t.partnerName);
  const was = prev ? { status: prev.status, signal: prev.signal } : null;
  const data = {
    status: d.status, method: ELEFIN_METHOD, signal: d.signal, reason: d.reason, ibAccountId: d.ibAccountId,
    brokerEmail: t.email ?? prev?.brokerEmail ?? null, checkedAt: now,
  };
  if (prev) await prisma.clientVerification.update({ where: { id: prev.id }, data });
  else await prisma.clientVerification.create({ data: { ...personWhere(t.userId, t.partnerId), ...data } });
  const changed = was?.status !== d.status || was?.signal !== d.signal;
  if (!changed) return null;
  const what = fact.affiliated ? `client #${fact.clientId} (${fact.status})` : 'not in the partner’s book';
  await logEvent({
    kind: `verify.elefin_${d.status === 'VERIFIED' ? 'verified' : fact.affiliated ? 'held' : 'not_found'}`, partnerId: t.partnerId, userId: t.userId,
    message: `Elefin lookup: ${what}; ${was?.status ?? 'new'} → ${d.status}`,
  });
  // Their Elefin accounts follow, then package access.
  await verifyUser(t.userId);
  await recomputeUser(t.userId);
  return d.status === 'VERIFIED' && was?.status !== 'VERIFIED' ? 'verified' : d.status !== 'VERIFIED' && was?.status === 'VERIFIED' ? 'unverified' : null;
}

/** GET /clients/lookup?email=. Exact match; the email is never logged or put in an error. */
export async function lookupEmail(client: ElefinClient, email: string): Promise<ElefinFact> {
  const data = await client.get(ELEFIN_PATHS.lookup, { email });
  const p = lookupData.safeParse(data);
  if (!p.success) throw new ElefinError('bad_response', 'Elefin’s lookup answer came back in a shape we don’t recognise.', 200, null, ELEFIN_PATHS.lookup);
  return p.data.affiliated ? { affiliated: true, clientId: p.data.client_id, status: p.data.status } : { affiliated: false };
}

// ── Who to ask about ─────────────────────────────────────────────────────────

export interface Candidate { userId: string; email: string; why: 'new' | 'email' | 'gone' | 'retry' | 'recheck' }

/**
 * Referred traders of this partner due a lookup, most useful first: never asked, changed
 * email, verified but missing from a full read of the book, not found (again after a
 * while), verified (now and then). Traders with an unconfirmed email wait.
 */
export async function lookupCandidates(partnerId: string, now: Date, limit: number, gone: Set<string> = new Set()): Promise<Candidate[]> {
  const [refs, rows] = await Promise.all([
    prisma.referral.findMany({ where: { partnerId }, select: { userId: true, attributedAt: true, user: { select: { email: true, emailVerified: true } } } }),
    prisma.clientVerification.findMany({
      where: { partnerId, broker: ELEFIN_BROKER, brokerAccountId: null, externalAccountId: null },
      select: { userId: true, status: true, method: true, checkedAt: true, brokerEmail: true },
    }),
  ]);
  const byUser = new Map(rows.map(r => [r.userId, r]));
  const t = now.getTime();
  const out: (Candidate & { rank: number; at: number })[] = [];
  for (const r of refs) {
    if (!r.user.emailVerified || !r.user.email) continue;
    const email = r.user.email.trim().toLowerCase();
    const row = byUser.get(r.userId);
    if (row?.method === 'manual') continue;
    const at = row?.checkedAt?.getTime() ?? 0;
    if (!row) out.push({ userId: r.userId, email, why: 'new', rank: 0, at });
    else if (row.brokerEmail !== email) out.push({ userId: r.userId, email, why: 'email', rank: 1, at });
    else if (gone.has(r.userId)) out.push({ userId: r.userId, email, why: 'gone', rank: 2, at });
    else if (row.status !== 'VERIFIED') {
      const fresh = t - r.attributedAt.getTime() < ELEFIN_LIMITS.newTraderDays * 86_400_000;
      if (t - at >= (fresh ? ELEFIN_LIMITS.recheckNewMs : ELEFIN_LIMITS.recheckOldMs)) out.push({ userId: r.userId, email, why: 'retry', rank: 3, at });
    } else if (t - at >= ELEFIN_LIMITS.recheckVerifiedMs) out.push({ userId: r.userId, email, why: 'recheck', rank: 4, at });
  }
  return out.sort((a, b) => a.rank - b.rank || a.at - b.at).slice(0, limit).map(({ rank: _r, at: _a, ...c }) => c);
}

/**
 * Applies the book to traders already matched to an Elefin client: status changes
 * (suspended / inactive / active again) without a lookup. Returns the traders whose
 * client wasn't in a full read — no longer in the partner's book — to look up again.
 */
export async function applyRoster(
  partner: { id: string; name: string }, book: Record<string, RosterEntry>, full: boolean, touched: Set<string>, now = new Date(),
): Promise<{ gone: Set<string>; verified: number; unverified: number }> {
  const rows = await prisma.clientVerification.findMany({
    where: { partnerId: partner.id, broker: ELEFIN_BROKER, brokerAccountId: null, externalAccountId: null, method: ELEFIN_METHOD, ibAccountId: { startsWith: REF_PREFIX } },
    select: { userId: true, ibAccountId: true, status: true, signal: true, brokerEmail: true },
  });
  const gone = new Set<string>();
  let verified = 0, unverified = 0;
  for (const r of rows) {
    const id = clientIdOfRef(r.ibAccountId)!;
    const e = book[id];
    if (!e) { if (full) gone.add(r.userId); continue; }
    if (!touched.has(id) && r.signal === `elefin-${statusOf(e[4])}`) continue;
    const ch = await applyFact({ userId: r.userId, partnerId: partner.id, partnerName: partner.name, email: r.brokerEmail }, { affiliated: true, clientId: id, status: statusOf(e[4]) }, now);
    if (ch === 'verified') verified++; else if (ch === 'unverified') unverified++;
  }
  return { gone, verified, unverified };
}

// ── The IB's key ("house" partner, ACCESS_HOUSE_PARTNER_CODE) ──────────────────
// Every partner's Elefin key reads the same IB, so one key can answer for traders with no
// partner, and for clients of partners who never connected one. A trader with no partner
// whom Elefin lists under the IB is linked to the house partner (source ADMIN).

type Conn = { partnerId: string; client: ElefinClient };

/** A partner's working Elefin connection (connected, not paused, approved host). */
async function connectionOf(partnerId: string, deps: { fetchImpl?: typeof fetch; sleep?: (ms: number) => Promise<void> } = {}): Promise<Conn | null> {
  const b = await prisma.partnerBroker.findUnique({ where: { partnerId_broker: { partnerId, broker: ELEFIN_BROKER } } });
  const cfg = isElefinConnected(b) ? elefinConfigOf(b) : null;
  if (!b || !cfg || cfg.pausedAt) return null;
  const { ibApiHosts } = await getProgramSettings();
  if (!baseUrlAllowed(cfg.baseUrl, ibApiHosts)) return null;
  return { partnerId, client: new ElefinClient({ baseUrl: cfg.baseUrl, token: decryptSecret(b.apiKey!), ...deps }) };
}

/** The house partner (active), or null when none is set. */
export async function housePartner(): Promise<{ id: string; name: string; code: string } | null> {
  const code = env.ACCESS_HOUSE_PARTNER_CODE;
  if (!code) return null;
  // Only a partner's primary code counts: a primary code can't be released, so the house
  // role can't pass to whoever claims a freed custom code later.
  const pc = await prisma.partnerCode.findUnique({ where: { code }, select: { code: true, isPrimary: true, partner: { select: { id: true, status: true, user: { select: { name: true } } } } } });
  if (!pc || !pc.isPrimary || pc.partner.status !== 'ACTIVE') return null;
  return { id: pc.partner.id, name: firstName(pc.partner.user.name), code: pc.code };
}

/**
 * Elefin's answer about a trader with no partner, asked with the house key. Listed under
 * the IB (any status) → linked to the house partner and recorded like any client of
 * theirs; not listed → only the time of the check is kept.
 */
export async function applyHouseFact(
  t: { userId: string; email: string }, fact: ElefinFact, house: { id: string; name: string; code: string }, now = new Date(),
): Promise<Change> {
  await prisma.userAccess.upsert({ where: { userId: t.userId }, create: { userId: t.userId, elefinCheckedAt: now }, update: { elefinCheckedAt: now } });
  if (!fact.affiliated) return null;
  const channel = await prisma.partnerChannel.findFirst({ where: { partnerId: house.id, slug: '' }, select: { id: true } });
  try {
    await prisma.referral.create({ data: { userId: t.userId, partnerId: house.id, channelId: channel?.id ?? null, code: house.code, source: 'ADMIN' } });
  } catch {
    return null; // they linked a partner meanwhile; that partner's check takes over
  }
  await logEvent({ kind: 'referral.elefin_match', partnerId: house.id, userId: t.userId, message: `Linked automatically: Elefin lists them under the IB (client #${fact.clientId})` });
  return applyFact({ userId: t.userId, partnerId: house.id, partnerName: house.name, email: t.email }, fact, now);
}

export interface HouseCandidate { userId: string; email: string; partner: { id: string; name: string } | null }

/**
 * Who the house key should ask about on a sync, after the house partner's own clients:
 * clients of active partners with no Elefin key of their own (same rules as
 * lookupCandidates), then traders with no partner who have opened the app (preview
 * started), aren't confirmed and are due: never asked, every 12 h for two weeks, then weekly.
 */
export async function houseCandidates(houseId: string, now: Date, limit: number): Promise<HouseCandidate[]> {
  if (limit <= 0) return [];
  const out: HouseCandidate[] = [];
  // Partners the scheduled sync won't cover: no key, a key that was never checked, or a
  // paused one. (Same test as syncDueElefin, so every active partner is in exactly one set.)
  const active = await prisma.partner.findMany({
    where: { status: 'ACTIVE', id: { not: houseId } },
    select: { id: true, user: { select: { name: true } }, ibBrokers: { where: { broker: ELEFIN_BROKER }, select: { method: true, apiKey: true, apiConfig: true } } },
  });
  const keyless = active.filter(p => {
    const b = p.ibBrokers[0];
    const cfg = b && b.method === 'API' && b.apiKey ? elefinConfigOf(b) : null;
    return !cfg || !!cfg.pausedAt;
  });
  for (const p of keyless) {
    if (out.length >= limit) break;
    const due = await lookupCandidates(p.id, now, limit - out.length);
    out.push(...due.map(d => ({ userId: d.userId, email: d.email, partner: { id: p.id, name: firstName(p.user.name) } })));
  }
  if (out.length >= limit) return out;
  const t = now.getTime();
  const rows = await prisma.userAccess.findMany({
    where: { previewStartedAt: { not: null }, elefinStatus: { not: 'VERIFIED' }, OR: [{ elefinCheckedAt: null }, { elefinCheckedAt: { lt: new Date(t - ELEFIN_LIMITS.recheckNewMs) } }] },
    orderBy: { elefinCheckedAt: { sort: 'asc', nulls: 'first' } },
    take: (limit - out.length) * 4,
    select: { userId: true, previewStartedAt: true, elefinCheckedAt: true },
  });
  if (!rows.length) return out;
  const users = await prisma.user.findMany({
    where: { id: { in: rows.map(r => r.userId) }, emailVerified: true, referral: { is: null }, partner: { is: null } },
    select: { id: true, email: true },
  });
  const email = new Map(users.map(u => [u.id, u.email]));
  for (const r of rows) {
    if (out.length >= limit) break;
    const e = email.get(r.userId);
    if (!e) continue;
    const fresh = t - (r.previewStartedAt?.getTime() ?? t) < ELEFIN_LIMITS.newTraderDays * 86_400_000;
    if (r.elefinCheckedAt && t - r.elefinCheckedAt.getTime() < (fresh ? ELEFIN_LIMITS.recheckNewMs : ELEFIN_LIMITS.recheckOldMs)) continue;
    out.push({ userId: r.userId, email: e.trim().toLowerCase(), partner: null });
  }
  return out;
}

// ── One trader, now (signup, email confirmed, late code, first visit, "check now") ──

const inflight = new Set<string>();
const recent = new Map<string, number>();
const COOLDOWN_MS = 10 * 60_000;
// One-off lookups spend the same Elefin budget as the scheduled sync, and it's someone
// else's key (the trader's partner, or the IB's). The per-trader cooldown alone lets a
// crowd of accounts use it up, so each key also gets a per-minute cap; past it a lookup
// is skipped and the scheduled sync picks the trader up.
const ON_DEMAND_PER_MIN = Math.max(5, Math.floor(ELEFIN_LIMITS.perMinute / 3));
const onDemand = new Map<string, number[]>();
function takeOnDemand(keyOwnerId: string, now = Date.now()): boolean {
  const used = (onDemand.get(keyOwnerId) ?? []).filter(t => t > now - 60_000);
  if (used.length >= ON_DEMAND_PER_MIN) { onDemand.set(keyOwnerId, used); return false; }
  used.push(now);
  onDemand.set(keyOwnerId, used);
  return true;
}
export function resetLookupCooldowns(): void { recent.clear(); onDemand.clear(); }

/**
 * Looks one trader up, if their email is confirmed: a referred trader with their active
 * partner's key (or the house key when the partner has none); a trader with no partner
 * with the house key. Never throws; at most once per trader per cooldown (10 minutes, or
 * less for a "check now"). Returns what changed (null: nothing / not asked).
 */
export async function lookupTrader(
  userId: string,
  deps: { fetchImpl?: typeof fetch; sleep?: (ms: number) => Promise<void> } = {},
  opts: { cooldownMs?: number } = {},
): Promise<Change | 'skipped'> {
  if (inflight.has(userId) || (recent.get(userId) ?? 0) > Date.now() - (opts.cooldownMs ?? COOLDOWN_MS)) return 'skipped';
  inflight.add(userId);
  try {
    const [user, ref] = await Promise.all([
      prisma.user.findUnique({ where: { id: userId }, select: { email: true, emailVerified: true, partner: { select: { id: true } } } }),
      prisma.referral.findUnique({ where: { userId }, select: { partnerId: true, partner: { select: { status: true, user: { select: { name: true } } } } } }),
    ]);
    if (!user?.emailVerified || !user.email) return 'skipped';
    if (ref && ref.partner.status !== 'ACTIVE') return 'skipped';
    const house = env.ACCESS_SOFT_GATE ? await housePartner() : null;
    // A partner is never anyone's client: no house lookup for them.
    if (!ref && (!house || user.partner)) return 'skipped';
    const conn = (ref ? await connectionOf(ref.partnerId, deps) : null) ?? (house ? await connectionOf(house.id, deps) : null);
    if (!conn) return 'skipped';
    if (!takeOnDemand(conn.partnerId)) return 'skipped';
    recent.set(userId, Date.now());
    if (recent.size > 20_000) { const old = Date.now() - COOLDOWN_MS; for (const [k, t] of recent) if (t < old) recent.delete(k); }
    const email = user.email.trim().toLowerCase();
    const fact = await lookupEmail(conn.client, email);
    if (ref) return await applyFact({ userId, partnerId: ref.partnerId, partnerName: firstName(ref.partner.user.name), email }, fact);
    return await applyHouseFact({ userId, email }, fact, house!);
  } catch (err) {
    // Only the kind: no email, no key. A refused key is noticed by the next sync (/me).
    logger.warn('[elefin] trader lookup failed', { userId, kind: err instanceof ElefinError ? err.kind : 'error' });
    return 'skipped';
  } finally {
    inflight.delete(userId);
  }
}

/** Fire-and-forget form for auth hooks and services. */
export function queueElefinLookup(userId: string): void {
  void lookupTrader(userId).catch(() => {});
}

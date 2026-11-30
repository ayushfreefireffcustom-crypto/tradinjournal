// Platform access rules — manual grants, Elefin verification, activity checks.
import { prisma, type UserAccess } from '@tradinjournal/db';
import type {
  AccessGateDto,
  AccessStatusDto,
  ActivityCheckResult,
  PlatformAccessStatusDto,
  VerifyElefinInput,
} from '@tradinjournal/contracts';
import { env } from '@tradinjournal/config';
import { logger } from '@tradinjournal/logger';
import { isAdmin } from '../../lib/admin.js';
import { getElefinProvider } from './elefin.provider.js';
import { getMaintenanceMode } from './settings.service.js';
import { findAccountsByUser } from '../accounts/accounts.repository.js';
import { fetchTrades } from '../trades/trades.service.js';
import { isDemoServer, isElefinLiveServer, isElefinServer } from '../../lib/broker-policy.js';
import { decideSoftGate } from './soft-gate.js';
export { isElefinServer };

const ACTIVITY_CACHE_MS = 15 * 60 * 1000;
const INACTIVE_CACHE_MS = 60 * 1000;

/** "Need 1 closed trade on Elefin in the last 30 days" (from the live settings). */
function activityRuleText(): string {
  const n = env.ACCESS_MIN_TRADES_7D;
  return `Need ${n} closed trade${n === 1 ? '' : 's'} on Elefin in the last ${env.ACCESS_ACTIVITY_WINDOW_DAYS} days`;
}

function normEmail(email: string): string {
  return email.trim().toLowerCase();
}


/**
 * What counts as proof of being an Elefin client:
 *   broker  — an MT5 account on an Elefin server, or a partner's Elefin confirmation;
 *   partner — a partner's confirmation only (Elefin's lookup with the partner's key, the
 *             partner's client list, or a manual review). An Elefin account alone isn't enough.
 * Partner mode without the partner programme would lock everyone out (no partner can
 * confirm anyone), so it falls back to broker rules and says so in the log once.
 */
let warnedNoProgramme = false;
function evidenceMode(): 'broker' | 'partner' | null {
  const m = env.ELEFIN_VERIFY_MODE;
  if (m === 'partner') {
    if (env.PARTNER_PROGRAM_ENABLED) return 'partner';
    if (!warnedNoProgramme) { warnedNoProgramme = true; logger.error('[access] ELEFIN_VERIFY_MODE=partner needs PARTNER_PROGRAM_ENABLED=true; using broker rules until it is on'); }
    return 'broker';
  }
  return m === 'broker' ? 'broker' : null;
}
/** Broker and partner modes: no Elefin API call of our own; the evidence decides. */
const brokerMode = () => evidenceMode() !== null;
const elefinCheck = (): 'broker' | 'partner' | 'api' => evidenceMode() ?? 'api';

/**
 * Elefin itself confirmed this trader as a partner's active client (the partner's Elefin
 * key, looked up by their confirmed email), or an admin verified them for Elefin. A
 * suspended or unknown client doesn't count.
 */
async function elefinConfirmedClient(userId: string): Promise<boolean> {
  const row = await prisma.clientVerification.findFirst({
    // Only while that partner is in the programme: a removed partner's confirmations are
    // never re-checked, so they can't keep someone in on their own.
    where: { userId, broker: 'elefin', brokerAccountId: null, externalAccountId: null, status: 'VERIFIED', partner: { status: 'ACTIVE' } },
    select: { id: true },
  });
  return !!row;
}

/**
 * Partner mode: confirmed as an Elefin client of their own partner (the one they're linked
 * to), by any route: Elefin's email lookup with the partner's key, their Elefin MT5 or
 * other account found on the partner's client list, or a manual review. Only while that
 * partner is active. A held answer (suspended or inactive at Elefin) is stored as
 * NOT_FOUND, so it doesn't count.
 */
async function partnerConfirmedClient(userId: string): Promise<boolean> {
  const ref = await prisma.referral.findUnique({ where: { userId }, select: { partnerId: true } });
  if (!ref) return false;
  const row = await prisma.clientVerification.findFirst({
    where: { userId, partnerId: ref.partnerId, broker: 'elefin', status: 'VERIFIED', partner: { status: 'ACTIVE' } },
    select: { id: true },
  });
  return !!row;
}

/**
 * An active partner (an admin-approved Elefin IB) isn't anyone's client. They keep the
 * broker-mode rule for their own journal: an MT5 account on an Elefin server.
 */
async function activePartner(userId: string): Promise<boolean> {
  const p = await prisma.partner.findUnique({ where: { userId }, select: { status: true } });
  return p?.status === 'ACTIVE';
}

const hasElefinMt5 = async (userId: string) =>
  (await prisma.brokerAccount.findMany({ where: { userId }, select: { server: true } })).some(a => isElefinLiveServer(a.server));

/** Is there proof right now, under the current mode? */
async function elefinEvidence(userId: string): Promise<boolean> {
  if (evidenceMode() === 'partner') {
    if (await partnerConfirmedClient(userId)) return true;
    return (await activePartner(userId)) && (await hasElefinMt5(userId));
  }
  return (await hasElefinMt5(userId)) || (await elefinConfirmedClient(userId));
}

const NO_EVIDENCE = {
  broker: 'No Elefin MT5 account connected and no partner’s Elefin confirmation',
  partner: 'Not confirmed as an Elefin client of a TRADElogs partner',
};

/**
 * Broker mode: the user's Elefin status follows the evidence — VERIFIED while they have an
 * MT5 account on an Elefin server or Elefin confirmed them through their partner's key,
 * PENDING otherwise. Manual grants are left alone.
 */
async function syncElefinFromAccounts(row: UserAccess): Promise<UserAccess> {
  if (row.source === 'MANUAL_GRANT') return row;
  const has = await elefinEvidence(row.userId);
  const want = has ? 'VERIFIED' : 'PENDING';
  const reason = NO_EVIDENCE[evidenceMode() ?? 'broker'];
  // Switching modes changes the reason someone is locked out: keep what admins see current.
  if (row.elefinStatus === want && (has || row.lastDeniedReason === reason)) return row;
  return prisma.userAccess.update({
    where: { userId: row.userId },
    data: has
      ? { elefinStatus: 'VERIFIED', source: 'ELEFIN_VERIFIED', elefinVerifiedAt: row.elefinStatus === 'VERIFIED' ? undefined : new Date(), lastDeniedReason: null }
      : { elefinStatus: 'PENDING', source: null, lastDeniedReason: reason },
  });
}

/**
 * Temporary (ACCESS_REFERRAL_OPEN): joined through an active partner's code or link, so
 * they're let straight in like a manual grant. Turning the flag off restores the normal rules.
 */
async function referralPass(userId: string): Promise<boolean> {
  if (!env.ACCESS_REFERRAL_OPEN || !env.PARTNER_PROGRAM_ENABLED || softGateOn()) return false;
  const ref = await prisma.referral.findUnique({ where: { userId }, select: { partner: { select: { status: true } } } });
  return ref?.partner.status === 'ACTIVE';
}

/**
 * ACCESS_ELEFIN_DEMO_PASS: an Elefin demo (practice) MT5 account is connected, so they're
 * let in like a manual grant — no partner/IB, Elefin or activity checks. Demo accounts
 * still never count as Elefin proof or trading activity anywhere else.
 */
async function elefinDemoPass(userId: string): Promise<boolean> {
  if (!env.ACCESS_ELEFIN_DEMO_PASS) return false;
  const accounts = await prisma.brokerAccount.findMany({ where: { userId }, select: { server: true } });
  return accounts.some(a => isElefinServer(a.server) && isDemoServer(a.server));
}

/** The soft gate runs in partner mode only (it needs partners and Elefin's answers). */
const softGateOn = () => env.ACCESS_SOFT_GATE && evidenceMode() === 'partner';

/**
 * Soft gate facts for someone not (yet) confirmed: their active partner and Elefin's
 * answer under it, and their free preview. The first visit starts the preview (for
 * everyone) and asks Elefin straight away, in the background.
 */
async function softGate(row: UserAccess): Promise<{ pass: boolean; gate: AccessGateDto }> {
  const userId = row.userId;
  const ref = await prisma.referral.findUnique({
    where: { userId },
    select: { partnerId: true, code: true, attributedAt: true, partner: { select: { status: true, user: { select: { name: true } }, codes: { where: { isPrimary: true }, select: { code: true }, take: 1 } } } },
  });
  const partner = ref?.partner.status === 'ACTIVE'
    ? { name: ref.partner.user.name.trim().split(/\s+/)[0] || ref.partner.user.name, code: ref.partner.codes[0]?.code ?? ref.code ?? null }
    : null;
  const verdict = partner && ref
    ? await prisma.clientVerification.findFirst({
      where: { userId, partnerId: ref.partnerId, broker: 'elefin', brokerAccountId: null, externalAccountId: null },
      orderBy: { createdAt: 'asc' },
      select: { status: true, signal: true, checkedAt: true },
    })
    : null;
  const now = Date.now();
  let previewStartedAt = row.previewStartedAt?.getTime() ?? null;
  if (previewStartedAt == null) {
    // Only the first request sets it (two tabs racing both read null).
    await prisma.userAccess.updateMany({ where: { userId, previewStartedAt: null }, data: { previewStartedAt: new Date(now) } });
    const fresh = await prisma.userAccess.findUnique({ where: { userId }, select: { previewStartedAt: true } });
    previewStartedAt = fresh?.previewStartedAt?.getTime() ?? now;
    void import('../partners/ib/elefin/verify.js').then(m => m.queueElefinLookup(userId)).catch(() => {});
  }
  return decideSoftGate({
    now,
    previewMinutes: env.ACCESS_PREVIEW_MINUTES,
    previewStartedAt,
    partner,
    verdict: verdict ? { status: verdict.status, signal: verdict.signal } : null,
    checkedAt: (partner ? verdict?.checkedAt : row.elefinCheckedAt)?.getTime() ?? null,
    signupUrl: env.ACCESS_ELEFIN_SIGNUP_URL ?? null,
    checkGraceMinutes: env.ACCESS_CHECK_GRACE_MINUTES,
    linkedAt: partner && ref ? ref.attributedAt.getTime() : null,
  });
}

async function getActiveGrant(email: string) {
  return prisma.accessGrant.findFirst({
    where: { email: normEmail(email), revokedAt: null },
  });
}

async function ensureUserAccess(userId: string) {
  return prisma.userAccess.upsert({
    where: { userId },
    create: { userId },
    update: {},
  });
}

function resolvePlatformStatus(input: {
  isAdminUser: boolean;
  maintenance: boolean;
  hasGrant: boolean;
  elefinStatus: string;
  activityStatus: string;
}): PlatformAccessStatusDto {
  if (input.maintenance && !input.isAdminUser) return 'MAINTENANCE';
  if (input.hasGrant || input.isAdminUser) return 'FULL_ACCESS';
  if (input.elefinStatus !== 'VERIFIED') return 'ELEFIN_REQUIRED';
  if (env.ACCESS_REQUIRE_ACTIVITY && input.activityStatus !== 'ACTIVE') return 'INACTIVE';
  return 'FULL_ACCESS';
}

/** New Elefin partners get a grace window from signup before the trade-activity gate applies. */
async function isWithinSignupGrace(userId: string): Promise<boolean> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { createdAt: true },
  });
  if (!user) return false;
  const graceMs = env.ACCESS_ACTIVITY_WINDOW_DAYS * 24 * 60 * 60 * 1000;
  return Date.now() - user.createdAt.getTime() < graceMs;
}

export async function syncManualGrant(userId: string, email: string): Promise<void> {
  const grant = await getActiveGrant(email);
  if (!grant) {
    // A row still marked as granted with no live grant behind it (the grant was revoked,
    // possibly while a status check was writing): take the copied "verified" back, so the
    // evidence is derived again from scratch.
    await prisma.userAccess.updateMany({
      where: { userId, source: 'MANUAL_GRANT' },
      data: { source: null, elefinStatus: 'PENDING', elefinVerifiedAt: null, activityStatus: 'UNKNOWN', activityCheckedAt: null, lastDeniedReason: 'Manual grant revoked' },
    });
    return;
  }
  await prisma.userAccess.upsert({
    where: { userId },
    create: {
      userId,
      source: 'MANUAL_GRANT',
      elefinStatus: 'VERIFIED',
      activityStatus: 'ACTIVE',
      elefinVerifiedAt: new Date(),
    },
    update: {
      source: 'MANUAL_GRANT',
      elefinStatus: 'VERIFIED',
      activityStatus: 'ACTIVE',
      elefinVerifiedAt: new Date(),
      lastDeniedReason: null,
    },
  });
}

export async function getAccessStatus(userId: string, email: string): Promise<AccessStatusDto> {
  const maintenance = await getMaintenanceMode();
  const adminUser = isAdmin(email);
  const partnerStatus = env.PARTNER_PROGRAM_ENABLED
    ? (await prisma.partner.findUnique({ where: { userId }, select: { status: true } }))?.status ?? null
    : null;

  // Open launch: skip Elefin / activity gates but still surface maintenance + admin.
  if (!env.PLATFORM_ACCESS_ENABLED) {
    return {
      status: maintenance.enabled && !adminUser ? 'MAINTENANCE' : 'FULL_ACCESS',
      source: null,
      elefinStatus: 'PENDING',
      activityStatus: 'ACTIVE',
      tradeCount7d: 0,
      minTradesRequired: env.ACCESS_MIN_TRADES_7D,
      activityWindowDays: env.ACCESS_ACTIVITY_WINDOW_DAYS,
      isAdmin: adminUser,
      partnerStatus,
      elefinCheck: elefinCheck(),
      maintenance: { enabled: maintenance.enabled, message: maintenance.message },
    };
  }

  await syncManualGrant(userId, email);
  let row = await ensureUserAccess(userId);
  if (brokerMode()) row = await syncElefinFromAccounts(row);
  const grant = !!(await getActiveGrant(email)) || (await referralPass(userId)) || (await elefinDemoPass(userId));

  // Trade activity, when the rule is on, is worked out here (cached), so this status,
  // the web gate and the API middleware all agree. A saved INACTIVE from earlier must
  // not lock out someone who has traded since, and a saved ACTIVE must not outlive the
  // window. New signups are let in for ACCESS_ACTIVITY_WINDOW_DAYS (checkActivity).
  let activityStatus = row.activityStatus;
  let tradeCount7d = row.tradeCount7d;
  if (row.elefinStatus === 'VERIFIED') {
    if (!env.ACCESS_REQUIRE_ACTIVITY || grant || adminUser) activityStatus = 'ACTIVE';
    else {
      const a = await checkActivity(userId, email);
      activityStatus = a.active ? 'ACTIVE' : 'INACTIVE';
      tradeCount7d = a.tradeCount7d;
    }
  }

  // Soft gate: not confirmed yet, so in for now (preview, or waiting on Elefin) or locked
  // behind the popup. Admins, grants and active partners never see it.
  let gate: AccessGateDto | null = null;
  let softPass = false;
  if (softGateOn() && !adminUser && !grant && row.elefinStatus !== 'VERIFIED') {
    if (partnerStatus === 'ACTIVE') softPass = true;
    else ({ pass: softPass, gate } = await softGate(row));
  }

  const status = softPass && !maintenance.enabled
    ? 'FULL_ACCESS'
    : resolvePlatformStatus({
      isAdminUser: adminUser,
      maintenance: maintenance.enabled,
      hasGrant: grant,
      elefinStatus: row.elefinStatus,
      activityStatus,
    });

  return {
    status,
    source: row.source,
    elefinStatus: row.elefinStatus,
    activityStatus,
    tradeCount7d,
    minTradesRequired: env.ACCESS_MIN_TRADES_7D,
    activityWindowDays: env.ACCESS_ACTIVITY_WINDOW_DAYS,
    isAdmin: adminUser,
    partnerStatus,
    elefinCheck: elefinCheck(),
    maintenance: { enabled: maintenance.enabled, message: maintenance.message },
    gate,
  };
}

export async function verifyElefin(userId: string, email: string, input: VerifyElefinInput): Promise<AccessStatusDto> {
  const grant = await getActiveGrant(email);
  if (grant) {
    await syncManualGrant(userId, email);
    return getAccessStatus(userId, email);
  }

  // Broker mode has nothing to call: connecting an Elefin MT5 account is the check.
  // Partner mode: ask Elefin again through the trader's partner (at most once every
  // 10 minutes per trader; it does nothing if the partner has no working Elefin key).
  if (evidenceMode() === 'partner') {
    try {
      const { lookupTrader } = await import('../partners/ib/elefin/verify.js');
      // Pressed "Check now": they may have just opened the account, so a short cooldown.
      await lookupTrader(userId, {}, { cooldownMs: 60_000 });
    } catch (err) {
      logger.warn('[access] partner Elefin recheck failed', { userId, err });
    }
  }
  if (brokerMode()) return getAccessStatus(userId, email);

  const verifyEmail = input.email?.trim().toLowerCase() ?? email;
  try {
    const result = await getElefinProvider().verifyUnderUs({
      email: verifyEmail,
      mt5Login: input.mt5Login,
    });

    if (result.verified) {
      // Mark Elefin verified; trade-activity starts after signup grace.
      // Keep activity UNKNOWN so post-grace checks still run (do not stamp ACTIVE).
      await prisma.userAccess.upsert({
        where: { userId },
        create: {
          userId,
          source: 'ELEFIN_VERIFIED',
          elefinStatus: 'VERIFIED',
          activityStatus: 'UNKNOWN',
          elefinUid: result.elefinUid ?? null,
          elefinVerifiedAt: new Date(),
          lastDeniedReason: null,
        },
        update: {
          source: 'ELEFIN_VERIFIED',
          elefinStatus: 'VERIFIED',
          activityStatus: 'UNKNOWN',
          elefinUid: result.elefinUid ?? null,
          elefinVerifiedAt: new Date(),
          lastDeniedReason: null,
        },
      });
    } else {
      await prisma.userAccess.upsert({
        where: { userId },
        create: {
          userId,
          elefinStatus: 'FAILED',
          lastDeniedReason: 'No Elefin account found under our referral',
        },
        update: {
          elefinStatus: 'FAILED',
          lastDeniedReason: 'No Elefin account found under our referral',
        },
      });
    }
  } catch (err) {
    logger.error('[access] Elefin verify failed', { err });
    throw err;
  }

  return getAccessStatus(userId, email);
}

/**
 * When Elefin last saw this trader close a trade, from their partner's synced Elefin book
 * (only for traders Elefin confirmed as that partner's client). Covers trading at Elefin
 * on an account they haven't connected here. Null when unknown.
 */
async function elefinLastTradeMs(userId: string): Promise<number | null> {
  const [row] = await prisma.$queryRaw<{ last: bigint | number | null }[]>`
    SELECT MAX((pb."apiConfig" #>> ARRAY['roster', 'clients', substr(cv."ibAccountId", ${ELEFIN_REF_PREFIX.length + 1}::int), '2'])::bigint) AS last
    FROM "client_verification" cv
    JOIN "partner_broker" pb ON pb."partnerId" = cv."partnerId" AND pb.broker = 'elefin'
      AND pb."apiKey" IS NOT NULL AND pb."apiConfig"->>'provider' = 'elefin'
    JOIN "partner" p ON p.id = cv."partnerId" AND p.status = 'ACTIVE'
    WHERE cv."userId" = ${userId} AND cv.broker = 'elefin' AND cv.status = 'VERIFIED'
      AND cv."brokerAccountId" IS NULL AND cv."externalAccountId" IS NULL
      AND cv."ibAccountId" LIKE ${`${ELEFIN_REF_PREFIX}%`}`;
  const last = row?.last == null ? null : Number(row.last);
  return last && Number.isFinite(last) ? last * 1000 : null;
}
/** Same as clientRef in partners/ib/elefin/verify.ts; kept here so access checks don't load the partner module. */
const ELEFIN_REF_PREFIX = 'elefin-client:';

/**
 * Closed trades in the activity window on the user's Elefin MT5 accounts. When none are
 * connected or none closed, Elefin's own last-trade date (partner-confirmed traders)
 * counts as one, so trading at Elefin keeps access even before MT5 is connected here.
 */
async function countElefinTrades7d(userId: string): Promise<number> {
  const windowMs = env.ACCESS_ACTIVITY_WINDOW_DAYS * 24 * 60 * 60 * 1000;
  const cutoff = Date.now() - windowMs;
  const mt5 = await countMt5Closed(userId, cutoff);
  if (mt5 > 0) return mt5;
  try {
    const last = await elefinLastTradeMs(userId);
    return last != null && last >= cutoff ? 1 : 0;
  } catch (err) {
    logger.warn('[access] Elefin last-trade lookup failed', { err });
    return 0;
  }
}

async function countMt5Closed(userId: string, cutoff: number): Promise<number> {
  const accounts = await findAccountsByUser(userId);
  // Demo trades don't count: the rule is about trading for real at Elefin.
  const elefinAccounts = accounts.filter(a => isElefinLiveServer(a.server));
  if (!elefinAccounts.length) return 0;
  let count = 0;

  for (const account of elefinAccounts) {
    try {
      // Stored data — never blocks a gated request on the bridge.
      const trades = await fetchTrades(userId, account.id, 'background');
      count += trades.filter(
        t =>
          t.status === 'CLOSED' &&
          t.closeTime &&
          new Date(t.closeTime).getTime() >= cutoff,
      ).length;
    } catch (err) {
      logger.warn('[access] activity check failed for account', { accountId: account.id, err });
    }
  }
  return count;
}

export async function checkActivity(userId: string, email: string, force = false): Promise<ActivityCheckResult> {
  const grant = await getActiveGrant(email);
  if (grant || isAdmin(email) || (await referralPass(userId)) || (await elefinDemoPass(userId))) {
    return {
      active: true,
      tradeCount7d: env.ACCESS_MIN_TRADES_7D,
      minTradesRequired: env.ACCESS_MIN_TRADES_7D,
      activityWindowDays: env.ACCESS_ACTIVITY_WINDOW_DAYS,
    };
  }

  // Trading only counts once they're in through Elefin; until then there's nothing to count,
  // and the reason they were refused (no Elefin account) must stay what admins see.
  const access = await prisma.userAccess.findUnique({ where: { userId }, select: { elefinStatus: true } });
  if (access?.elefinStatus !== 'VERIFIED') {
    return { active: false, tradeCount7d: 0, minTradesRequired: env.ACCESS_MIN_TRADES_7D, activityWindowDays: env.ACCESS_ACTIVITY_WINDOW_DAYS };
  }

  // Grace from signup date: don't require trades until the activity window
  // has elapsed since the user first signed up. Do not persist ACTIVE — that
  // would bypass the gate permanently after grace ends.
  if (await isWithinSignupGrace(userId)) {
    await prisma.userAccess.updateMany({
      where: { userId },
      data: {
        lastDeniedReason: null,
        activityCheckedAt: new Date(),
      },
    });
    return {
      active: true,
      tradeCount7d: 0,
      minTradesRequired: env.ACCESS_MIN_TRADES_7D,
      activityWindowDays: env.ACCESS_ACTIVITY_WINDOW_DAYS,
    };
  }

  const row = await ensureUserAccess(userId);
  const now = Date.now();
  // A pass is remembered for 15 minutes; a lock only for a minute, so someone who just
  // traded gets back in quickly. UNKNOWN (never counted) always counts now.
  const ttl = row.activityStatus === 'ACTIVE' ? ACTIVITY_CACHE_MS : row.activityStatus === 'INACTIVE' ? INACTIVE_CACHE_MS : 0;
  const cached =
    !force &&
    row.activityCheckedAt &&
    now - row.activityCheckedAt.getTime() < ttl;

  const tradeCount = cached ? row.tradeCount7d : await countElefinTrades7d(userId);
  const active = tradeCount >= env.ACCESS_MIN_TRADES_7D;
  const activityStatus = active ? 'ACTIVE' : 'INACTIVE';

  if (!cached) {
    await prisma.userAccess.update({
      where: { userId },
      data: {
        tradeCount7d: tradeCount,
        activityStatus,
        activityCheckedAt: new Date(),
        lastDeniedReason: active
          ? null
          : activityRuleText(),
      },
    });
  }

  return {
    active,
    tradeCount7d: tradeCount,
    minTradesRequired: env.ACCESS_MIN_TRADES_7D,
    activityWindowDays: env.ACCESS_ACTIVITY_WINDOW_DAYS,
  };
}

/** Throws if user cannot access protected platform routes. */
export async function assertPlatformAccess(
  userId: string,
  email: string,
  opts?: { requireActivity?: boolean },
): Promise<number | void> {
  if (!env.PLATFORM_ACCESS_ENABLED) {
    // Still honour maintenance when gates are otherwise off.
    const maintenance = await getMaintenanceMode();
    if (maintenance.enabled && !isAdmin(email)) {
      const { MaintenanceError } = await import('../../http/errors.js');
      throw new MaintenanceError(maintenance.message ?? undefined, maintenance.message ?? undefined);
    }
    return;
  }

  const status = await getAccessStatus(userId, email);

  if (status.status === 'MAINTENANCE') {
    const { MaintenanceError } = await import('../../http/errors.js');
    throw new MaintenanceError(status.maintenance.message ?? undefined, status.maintenance.message ?? undefined);
  }
  if (status.status === 'ELEFIN_REQUIRED') {
    const { AccessElefinRequiredError } = await import('../../http/errors.js');
    throw new AccessElefinRequiredError();
  }

  // getAccessStatus already counted trade activity (admins, grants and new signups pass).
  // Routes that let an inactive user fix it (their broker accounts) skip only this part.
  if (status.status === 'INACTIVE' && opts?.requireActivity !== false) {
    const { AccessInactiveError } = await import('../../http/errors.js');
    throw new AccessInactiveError(`${activityRuleText()}. Trade on Elefin, then recheck.`, status.tradeCount7d);
  }
  // How long the middleware may remember this pass: a free preview ends on the second.
  if (status.gate?.state === 'preview' && status.gate.endsInSec != null) return status.gate.endsInSec * 1000;
}

export async function recheckUserAccess(userId: string): Promise<void> {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { email: true } });
  if (!user?.email) return;
  await syncManualGrant(userId, user.email);
  const row = await prisma.userAccess.findUnique({ where: { userId } });
  if (!row || row.source === 'MANUAL_GRANT') return;
  if (brokerMode()) await syncElefinFromAccounts(row);
  else if (row.elefinStatus !== 'VERIFIED') {
    await verifyElefin(userId, user.email, { email: user.email });
  }
  if (env.ACCESS_REQUIRE_ACTIVITY) await checkActivity(userId, user.email, true);
}

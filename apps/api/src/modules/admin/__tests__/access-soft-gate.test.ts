// Soft gate (ACCESS_SOFT_GATE, partner mode): everyone gets in first, then the popup locks
// the app once a trader's free preview is over (no partner) or Elefin says no (partner).
import { describe, it, expect, beforeEach, vi } from 'vitest';

const env = {
  PLATFORM_ACCESS_ENABLED: true,
  ELEFIN_VERIFY_MODE: 'partner',
  ACCESS_REQUIRE_ACTIVITY: false,
  ACCESS_MIN_TRADES_7D: 1,
  ACCESS_ACTIVITY_WINDOW_DAYS: 30,
  PARTNER_PROGRAM_ENABLED: true,
  ACCESS_REFERRAL_OPEN: true,
  ACCESS_SOFT_GATE: true,
  ACCESS_ELEFIN_DEMO_PASS: true,
  ACCESS_PREVIEW_MINUTES: 3,
  ACCESS_CHECK_GRACE_MINUTES: 60,
  ACCESS_ELEFIN_SIGNUP_URL: 'https://example.test/join' as string | undefined,
  ADMIN_EMAILS_LIST: ['admin@test.com'],
  MACRO_ADMIN_EMAILS_LIST: [],
};
vi.mock('@tradinjournal/config', () => ({ env }));
vi.mock('@tradinjournal/logger', () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));

type Row = { userId: string; source: string | null; elefinStatus: string; activityStatus: string; tradeCount7d: number; activityCheckedAt: Date | null; lastDeniedReason: string | null; previewStartedAt: Date | null; elefinCheckedAt: Date | null };
const rows = new Map<string, Row>();
let grants: { email: string }[] = [];
let referrals: Record<string, string> = {};
let partnerStatus: Record<string, string> = {};
let partnerOf: Record<string, string> = {};
let linkedAt: Record<string, Date> = {};
let servers: Record<string, ({ server: string; isDemo?: boolean } | string)[]> = {};
let verifs: { userId: string; partnerId: string; broker: string; status: string; signal?: string | null; checkedAt?: Date | null }[] = [];
const queueElefinLookup = vi.fn();
const lookupTrader = vi.fn(async () => 'skipped');
const blank = (userId: string): Row => ({ userId, source: null, elefinStatus: 'PENDING', activityStatus: 'UNKNOWN', tradeCount7d: 0, activityCheckedAt: null, lastDeniedReason: null, previewStartedAt: null, elefinCheckedAt: null });

vi.mock('@tradinjournal/db', () => ({
  prisma: {
    accessGrant: { findFirst: vi.fn(async ({ where }: { where: { email: string } }) => grants.find(g => g.email === where.email) ?? null) },
    userAccess: {
      upsert: vi.fn(async ({ where, create, update }: { where: { userId: string }; create: Partial<Row>; update: Partial<Row> }) => {
        const prev = rows.get(where.userId);
        const next = prev ? { ...prev, ...update } : { ...blank(where.userId), ...create };
        rows.set(where.userId, next);
        return next;
      }),
      update: vi.fn(async ({ where, data }: { where: { userId: string }; data: Partial<Row> }) => {
        const next = { ...rows.get(where.userId)!, ...Object.fromEntries(Object.entries(data).filter(([, v]) => v !== undefined)) };
        rows.set(where.userId, next);
        return next;
      }),
      updateMany: vi.fn(async ({ where, data }: { where: { userId: string; previewStartedAt?: null; source?: string }; data: Partial<Row> }) => {
        const r = rows.get(where.userId);
        if (!r || (where.previewStartedAt === null && r.previewStartedAt) || (where.source !== undefined && r.source !== where.source)) return { count: 0 };
        rows.set(where.userId, { ...r, ...data });
        return { count: 1 };
      }),
      findUnique: vi.fn(async ({ where }: { where: { userId: string } }) => rows.get(where.userId) ?? null),
    },
    referral: {
      findUnique: vi.fn(async ({ where }: { where: { userId: string } }) => {
        const p = referrals[where.userId];
        return p ? { partnerId: p, code: 'OLD', attributedAt: linkedAt[where.userId] ?? new Date(Date.now() - 30 * 86_400_000), partner: { status: partnerStatus[p], user: { name: 'Amrev Partner' }, codes: [{ code: 'AMREVX' }] } } : null;
      }),
    },
    clientVerification: {
      findFirst: vi.fn(async ({ where }: { where: { userId: string; partnerId?: string; broker: string; status?: string; partner?: { status: string } } }) =>
        verifs.find(v => v.userId === where.userId && v.broker === where.broker
          && (where.status === undefined || v.status === where.status)
          && (where.partnerId === undefined || v.partnerId === where.partnerId)
          && (!where.partner || partnerStatus[v.partnerId] === where.partner.status)) ?? null),
    },
    brokerAccount: { findMany: vi.fn(async ({ where }: { where: { userId: string } }) => (servers[where.userId] ?? []).map(a => (typeof a === 'string' ? { server: a, isDemo: false } : { isDemo: false, ...a }))) },
    user: { findUnique: vi.fn(async () => ({ createdAt: new Date(Date.now() - 1000), email: 'x@test.com' })) },
    $queryRaw: vi.fn(async () => [{ last: null }]),
    partner: { findUnique: vi.fn(async ({ where }: { where: { userId: string } }) => (partnerOf[where.userId] ? { status: partnerOf[where.userId] } : null)) },
  },
}));
vi.mock('../settings.service.js', () => ({ getMaintenanceMode: vi.fn(async () => ({ enabled: false, message: null })) }));
vi.mock('../elefin.provider.js', () => ({ getElefinProvider: () => ({ verifyUnderUs: vi.fn() }) }));
vi.mock('../../partners/ib/elefin/verify.js', () => ({ lookupTrader, queueElefinLookup }));
vi.mock('../../accounts/accounts.repository.js', () => ({ findAccountsByUser: vi.fn(async () => []) }));
vi.mock('../../trades/trades.service.js', () => ({ fetchTrades: vi.fn(async () => []) }));

const svc = await import('../access.service.js');
const get = (u: string, e = `${u}@test.com`) => svc.getAccessStatus(u, e);
const flush = () => new Promise(r => setTimeout(r, 0));

describe('soft gate', () => {
  beforeEach(() => {
    rows.clear(); grants = []; referrals = {}; linkedAt = {}; partnerStatus = { p1: 'ACTIVE', pz: 'SUSPENDED' }; partnerOf = {}; verifs = []; servers = {}; env.ACCESS_ELEFIN_DEMO_PASS = true;
    env.ACCESS_SOFT_GATE = true; env.ELEFIN_VERIFY_MODE = 'partner'; env.ACCESS_ELEFIN_SIGNUP_URL = 'https://example.test/join';
    queueElefinLookup.mockClear();
  });

  it('no partner: first visit starts the preview and asks Elefin once, in the background', async () => {
    const s = await get('u1');
    expect(s.status).toBe('FULL_ACCESS');
    expect(s.gate).toMatchObject({ state: 'preview', reason: 'not_registered', endsInSec: 180, signupUrl: 'https://example.test/join', partner: null });
    expect(rows.get('u1')?.previewStartedAt).toBeInstanceOf(Date);
    await flush();
    expect(queueElefinLookup).toHaveBeenCalledTimes(1);
    await get('u1');
    await flush();
    expect(queueElefinLookup).toHaveBeenCalledTimes(1); // not on every request
  });

  it('no partner: after the preview the app is locked (API refuses too)', async () => {
    rows.set('u2', { ...blank('u2'), previewStartedAt: new Date(Date.now() - 4 * 60_000) });
    const s = await get('u2');
    expect(s.status).toBe('ELEFIN_REQUIRED');
    expect(s.gate).toMatchObject({ state: 'blocked', reason: 'not_registered' });
    await expect(svc.assertPlatformAccess('u2', 'u2@test.com')).rejects.toMatchObject({ code: 'ACCESS_ELEFIN_REQUIRED' });
  });

  it('partner: in while Elefin hasn’t answered (the referral-open switch no longer matters)', async () => {
    referrals = { u3: 'p1' };
    const s = await get('u3');
    expect(s.status).toBe('FULL_ACCESS');
    expect(s.gate).toMatchObject({ state: 'checking', partner: { name: 'Amrev', code: 'AMREVX' } });
    expect(rows.get('u3')?.previewStartedAt).toBeInstanceOf(Date); // their preview starts too
  });

  it('partner: no answer from Elefin after the grace period locks them (unconfirmed)', async () => {
    referrals = { u13: 'p1' };
    rows.set('u13', { ...blank('u13'), previewStartedAt: new Date(Date.now() - 61 * 60_000) });
    const s = await get('u13');
    expect(s.status).toBe('ELEFIN_REQUIRED');
    expect(s.gate).toMatchObject({ state: 'blocked', reason: 'unconfirmed' });
    await expect(svc.assertPlatformAccess('u13', 'u13@test.com')).rejects.toMatchObject({ code: 'ACCESS_ELEFIN_REQUIRED' });
  });

  it('a locked trader who types a partner code stays locked until Elefin answers', async () => {
    referrals = { u14: 'p1' };
    rows.set('u14', { ...blank('u14'), previewStartedAt: new Date(Date.now() - 5 * 60_000) });
    linkedAt = { u14: new Date(Date.now() - 2000) };
    const s = await get('u14');
    expect(s.status).toBe('ELEFIN_REQUIRED');
    expect(s.gate).toMatchObject({ state: 'blocked', reason: 'unconfirmed', partner: { name: 'Amrev' } });
  });

  it('a preview pass tells the middleware when it ends', async () => {
    rows.set('u15', { ...blank('u15'), previewStartedAt: new Date(Date.now() - 170_000) });
    const ms = await svc.assertPlatformAccess('u15', 'u15@test.com');
    expect(ms).toBeGreaterThan(0);
    expect(ms).toBeLessThanOrEqual(10_000);
  });

  it('a revoked grant takes its copied "verified" with it on the next check', async () => {
    rows.set('u16', { ...blank('u16'), source: 'MANUAL_GRANT', elefinStatus: 'VERIFIED', activityStatus: 'ACTIVE', previewStartedAt: new Date(Date.now() - 10 * 60_000) });
    const s = await get('u16'); // no live grant for u16@test.com
    expect(rows.get('u16')).toMatchObject({ source: null, elefinStatus: 'PENDING' });
    expect(s.status).toBe('ELEFIN_REQUIRED');
  });

  it('partner: Elefin says no, but they get their 3 minutes first', async () => {
    referrals = { u12: 'p1' };
    verifs = [{ userId: 'u12', partnerId: 'p1', broker: 'elefin', status: 'NOT_FOUND', signal: 'elefin-none' }];
    const s = await get('u12');
    expect(s.status).toBe('FULL_ACCESS');
    expect(s.gate).toMatchObject({ state: 'preview', reason: 'not_under_ib', endsInSec: 180 });
  });

  it('partner: locked once Elefin says they aren’t under the IB and the preview is over', async () => {
    referrals = { u4: 'p1' };
    rows.set('u4', { ...blank('u4'), previewStartedAt: new Date(Date.now() - 4 * 60_000) });
    verifs = [{ userId: 'u4', partnerId: 'p1', broker: 'elefin', status: 'NOT_FOUND', signal: 'elefin-none', checkedAt: new Date() }];
    const s = await get('u4');
    expect(s.status).toBe('ELEFIN_REQUIRED');
    expect(s.gate).toMatchObject({ state: 'blocked', reason: 'not_under_ib', partner: { name: 'Amrev' } });
    expect(s.gate?.checkedAt).toBeTruthy();
  });

  it('partner: on hold at Elefin', async () => {
    referrals = { u5: 'p1' };
    rows.set('u5', { ...blank('u5'), previewStartedAt: new Date(Date.now() - 4 * 60_000) });
    verifs = [{ userId: 'u5', partnerId: 'p1', broker: 'elefin', status: 'NOT_FOUND', signal: 'elefin-suspended' }];
    expect((await get('u5')).gate?.reason).toBe('on_hold');
  });

  it('confirmed traders, grants, admins and active partners never see the gate', async () => {
    referrals = { u6: 'p1' };
    verifs = [{ userId: 'u6', partnerId: 'p1', broker: 'elefin', status: 'VERIFIED' }];
    expect(await get('u6')).toMatchObject({ status: 'FULL_ACCESS', gate: null });
    grants = [{ email: 'u7@test.com' }];
    expect(await get('u7')).toMatchObject({ status: 'FULL_ACCESS', gate: null });
    expect(await get('a1', 'admin@test.com')).toMatchObject({ status: 'FULL_ACCESS', gate: null });
    partnerOf = { u8: 'ACTIVE' };
    expect(await get('u8')).toMatchObject({ status: 'FULL_ACCESS', gate: null });
  });

  it('a suspended partner’s client is treated as having no partner (preview)', async () => {
    referrals = { u9: 'pz' };
    expect((await get('u9')).gate).toMatchObject({ state: 'preview', partner: null });
  });

  it('switch off: the old rules (no gate, referral-open applies again)', async () => {
    env.ACCESS_SOFT_GATE = false;
    referrals = { u10: 'p1' };
    expect(await get('u10')).toMatchObject({ status: 'FULL_ACCESS', gate: null });
    expect(await get('u11')).toMatchObject({ status: 'ELEFIN_REQUIRED', gate: null });
  });

  it('an Elefin demo account connected: in, no partner or Elefin check, even after the preview', async () => {
    rows.set('d1', { ...blank('d1'), previewStartedAt: new Date(Date.now() - 4 * 60_000) });
    servers = { d1: ['Elefin-Demo'] };
    const s = await get('d1');
    expect(s.status).toBe('FULL_ACCESS');
    expect(s.gate).toBeFalsy();
    await expect(svc.assertPlatformAccess('d1', 'd1@test.com')).resolves.toBeUndefined();
    // Not a partner and Elefin said no: still in.
    referrals = { d1: 'p1' }; verifs = [{ userId: 'd1', partnerId: 'p1', broker: 'elefin', status: 'NOT_FOUND', signal: 'elefin-none' }];
    expect((await get('d1')).status).toBe('FULL_ACCESS');
  });

  it('Elefin keeps demos on Elefin-Trade: MT5 saying demo is what counts', async () => {
    rows.set('d3', { ...blank('d3'), previewStartedAt: new Date(Date.now() - 4 * 60_000) });
    servers = { d3: [{ server: 'Elefin-Trade', isDemo: false }] };
    expect((await get('d3')).status).toBe('ELEFIN_REQUIRED');
    servers = { d3: [{ server: 'Elefin-Trade', isDemo: true }] };
    expect((await get('d3')).status).toBe('FULL_ACCESS');
  });

  it('a demo at another broker doesn’t count, and the switch turns the demo pass off', async () => {
    rows.set('d2', { ...blank('d2'), previewStartedAt: new Date(Date.now() - 4 * 60_000) });
    servers = { d2: ['XMGlobal-MT5 Demo', { server: 'XMGlobal-MT5 10', isDemo: true }] };
    expect((await get('d2')).status).toBe('ELEFIN_REQUIRED');
    servers = { d2: ['Elefin-Demo'] };
    env.ACCESS_ELEFIN_DEMO_PASS = false;
    expect((await get('d2')).status).toBe('ELEFIN_REQUIRED');
  });
});

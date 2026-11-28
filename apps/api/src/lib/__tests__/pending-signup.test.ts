// What happens when an unconfirmed sign-up's email is confirmed, with the database
// mocked. The end-to-end flows are in pending-signup.integration.test.ts.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({
  user: { findUnique: vi.fn(), findMany: vi.fn(), deleteMany: vi.fn() },
  verification: { findFirst: vi.fn(), deleteMany: vi.fn(), create: vi.fn() },
  session: { deleteMany: vi.fn() },
  account: { updateMany: vi.fn() },
  referral: { deleteMany: vi.fn() },
  referralClick: { updateMany: vi.fn() },
  $transaction: vi.fn(async (ops: unknown[]) => Promise.all(ops)),
}));

vi.mock('@tradinjournal/db', () => ({ prisma: db }));
vi.mock('@tradinjournal/config', () => ({ env: { PARTNER_PROGRAM_ENABLED: true } }));
vi.mock('@tradinjournal/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('../../modules/partners/attribution.service.js', () => ({ attributeNewUser: vi.fn() }));
vi.mock('../../modules/me/location.service.js', () => ({ geocodeUserIfNeeded: vi.fn(async () => {}) }));

const { onEmailConfirmed, purgeStalePendingSignups, PENDING_SIGNUP_TTL_MS } = await import('../pending-signup.js');

function ctx(opts: { path?: string; cookie?: string | null } = {}) {
  return {
    path: opts.path ?? '/email-otp/verify-email',
    body: { email: 'Owner@Example.com' },
    context: {
      secret: 's',
      password: { hash: vi.fn(async (p: string) => `hash:${p}`) },
      createAuthCookie: (name: string) => ({ name: `better-auth.${name}`, attributes: {} }),
    },
    getSignedCookie: vi.fn(async () => opts.cookie ?? null),
    setSignedCookie: vi.fn(async () => {}),
    setCookie: vi.fn(),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  db.user.findUnique.mockResolvedValue({ id: 'u1', emailVerified: false });
  db.verification.findFirst.mockResolvedValue({ value: 'nonce-1' });
});

describe('onEmailConfirmed', () => {
  it('does nothing for updates that do not confirm an email', async () => {
    expect(await onEmailConfirmed({ name: 'x' }, ctx())).toEqual({});
    expect(db.user.findUnique).not.toHaveBeenCalled();
  });

  it('does nothing for an address that was already confirmed', async () => {
    db.user.findUnique.mockResolvedValue({ id: 'u1', emailVerified: true });
    expect(await onEmailConfirmed({ emailVerified: true }, ctx())).toEqual({});
    expect(db.account.updateMany).not.toHaveBeenCalled();
  });

  it('keeps the registration when the registering browser confirms', async () => {
    const c = ctx({ cookie: 'nonce-1' });
    expect(await onEmailConfirmed({ emailVerified: true }, c)).toEqual({});
    expect(db.user.findUnique).toHaveBeenCalledWith(expect.objectContaining({ where: { email: 'owner@example.com' } }));
    expect(db.account.updateMany).not.toHaveBeenCalled();
    expect(db.referral.deleteMany).not.toHaveBeenCalled();
    // The binding is single-use and the cookie is cleared.
    expect(db.verification.deleteMany).toHaveBeenCalledWith({ where: { identifier: 'signup-binding-u1' } });
    expect(c.setCookie).toHaveBeenCalledWith('better-auth.signup_bind', '', expect.objectContaining({ maxAge: 0 }));
  });

  it.each([
    ['no cookie', null],
    ['a stale cookie', 'nonce-0'],
  ])('wipes password, referral and sessions with %s', async (_label, cookie) => {
    const c = ctx({ cookie });
    expect(await onEmailConfirmed({ emailVerified: true }, c)).toEqual({ referralCode: null, image: null });
    expect(db.account.updateMany).toHaveBeenCalledWith({ where: { userId: 'u1', providerId: 'credential' }, data: { password: expect.stringMatching(/^hash:/) } });
    expect(db.referral.deleteMany).toHaveBeenCalledWith({ where: { userId: 'u1' } });
    expect(db.referralClick.updateMany).toHaveBeenCalledWith({ where: { convertedUserId: 'u1' }, data: { convertedUserId: null } });
    expect(db.session.deleteMany).toHaveBeenCalledWith({ where: { userId: 'u1' } });
  });

  it('keeps the password a reset-by-code has just set', async () => {
    expect(await onEmailConfirmed({ emailVerified: true }, ctx({ path: '/email-otp/reset-password' }))).toEqual({ referralCode: null, image: null });
    expect(db.account.updateMany).not.toHaveBeenCalled();
    expect(db.referral.deleteMany).toHaveBeenCalled();
  });

  it('wipes when no binding row exists (sign-ups from before this change)', async () => {
    db.verification.findFirst.mockResolvedValue(null);
    expect(await onEmailConfirmed({ emailVerified: true }, ctx({ cookie: 'nonce-1' }))).toEqual({ referralCode: null, image: null });
  });
});

describe('purgeStalePendingSignups', () => {
  it('deletes only unconfirmed, untouched-for-the-TTL, non-partner users', async () => {
    db.user.findMany.mockResolvedValue([{ id: 'a' }, { id: 'b' }]);
    db.user.deleteMany.mockResolvedValue({ count: 2 });
    const now = Date.UTC(2026, 10, 28);
    expect(await purgeStalePendingSignups(now)).toBe(2);
    const cutoff = new Date(now - PENDING_SIGNUP_TTL_MS);
    expect(db.user.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { emailVerified: false, createdAt: { lt: cutoff }, updatedAt: { lt: cutoff }, partner: { is: null } },
    }));
    expect(db.user.deleteMany).toHaveBeenCalledWith({ where: { id: { in: ['a', 'b'] }, emailVerified: false } });
    expect(db.verification.deleteMany).toHaveBeenCalledWith({ where: { identifier: { in: ['signup-binding-a', 'signup-binding-b'] } } });
  });

  it('is a no-op when nothing is stale', async () => {
    db.user.findMany.mockResolvedValue([]);
    expect(await purgeStalePendingSignups()).toBe(0);
    expect(db.user.deleteMany).not.toHaveBeenCalled();
  });
});

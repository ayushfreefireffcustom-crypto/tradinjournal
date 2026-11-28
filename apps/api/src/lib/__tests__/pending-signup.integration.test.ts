// Unconfirmed email sign-ups, end to end through the real better-auth handler and a
// disposable Postgres. Each "browser" keeps its own cookies. Email is captured, not
// sent. Skipped unless PARTNERS_TEST_DB points at a local database:
//   PARTNERS_TEST_DB=postgresql://tj@localhost:5444/tradinjournal_test pnpm --filter @tradinjournal/api test
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const DB = process.env.PARTNERS_TEST_DB;
const local = !!DB && /localhost|127\.0\.0\.1/.test(DB);
const tag = `ps${Date.now()}`;
const DAY = 86_400_000;

describe.skipIf(!local)('pending sign-ups (integration)', () => {
  let prisma: typeof import('@tradinjournal/db').prisma;
  let auth: typeof import('../auth.js').auth;
  let purge: typeof import('../pending-signup.js').purgeStalePendingSignups;
  let base = '', origin = '';
  const sent: { to: string; subject: string }[] = [];
  const codes = { a: '', b: '' };
  const partners = { a: '', b: '' };
  let n = 0;
  const addr = () => `${tag}-${++n}@signup.test`;

  class Browser {
    private jar = new Map<string, string>();
    private header() { return [...this.jar].map(([k, v]) => `${k}=${v}`).join('; '); }
    async call(path: string, body?: unknown, method = 'POST'): Promise<Response> {
      const res = await auth.handler(new Request(`${base}${path}`, {
        method,
        headers: { 'content-type': 'application/json', origin, cookie: this.header() },
        body: body === undefined ? undefined : JSON.stringify(body),
      }));
      for (const sc of res.headers.getSetCookie()) {
        const [pair = '', ...attrs] = sc.split(';');
        const i = pair.indexOf('=');
        const name = pair.slice(0, i).trim(), value = pair.slice(i + 1);
        if (!value || attrs.some(a => /^\s*max-age=0\s*$/i.test(a))) this.jar.delete(name); else this.jar.set(name, value);
      }
      return res;
    }
    signUp(email: string, password: string, extra: Record<string, unknown> = {}) {
      return this.call('/sign-up/email', { email, password, name: extra.name ?? 'Someone', ...extra });
    }
    signIn(email: string, password: string) { return this.call('/sign-in/email', { email, password }); }
    verify(email: string, otp: string) { return this.call('/email-otp/verify-email', { email, otp }); }
    async me(): Promise<{ user: { id: string; email: string } } | null> { return (await this.call('/get-session', undefined, 'GET')).json() as never; }
  }

  /** The code most recently stored for `email` (codes are stored plain). */
  async function latestCode(email: string, type = 'email-verification'): Promise<string> {
    const row = await prisma.verification.findFirst({ where: { identifier: `${type}-otp-${email}` }, orderBy: { createdAt: 'desc' } });
    return row!.value.split(':')[0]!;
  }
  const referral = (email: string) => prisma.referral.findFirst({ where: { user: { email } }, select: { partnerId: true } });
  /** Signs in from a fresh browser: 200 when the password works. */
  const passwordStatus = async (email: string, password: string) => (await new Browser().signIn(email, password)).status;

  beforeAll(async () => {
    vi.resetModules();
    Object.assign(process.env, { DATABASE_URL: DB, DIRECT_URL: DB, PARTNER_PROGRAM_ENABLED: 'true' });
    vi.doMock('../email/client.js', () => ({ sendEmail: async (a: { to: string; subject: string }) => { sent.push(a); } }));
    ({ prisma } = await import('@tradinjournal/db'));
    ({ auth } = await import('../auth.js'));
    ({ purgeStalePendingSignups: purge } = await import('../pending-signup.js'));
    const { env } = await import('@tradinjournal/config');
    base = `${env.AUTH_URL.replace(/\/+$/, '')}/api/auth`;
    origin = env.APP_URL.replace(/\/+$/, '');

    for (const k of ['a', 'b'] as const) {
      const owner = await prisma.user.create({ data: { name: `Partner ${k}`, email: `${tag}-partner-${k}@partners.test`, emailVerified: true } });
      const p = await prisma.partner.create({ data: { userId: owner.id, status: 'ACTIVE', approvedAt: new Date() } });
      codes[k] = `${k}${tag}`.toUpperCase().slice(0, 20);
      await prisma.partnerCode.create({ data: { partnerId: p.id, code: codes[k], isPrimary: true } });
      partners[k] = p.id;
    }
  });

  afterAll(async () => {
    await prisma?.user.deleteMany({ where: { email: { startsWith: tag } } });
    await prisma?.verification.deleteMany({ where: { identifier: { contains: tag } } });
    await prisma?.$disconnect();
  });

  it('a second sign-up replaces the pending one; the owner ends up with their own password and referral', async () => {
    const email = addr();
    const attacker = new Browser(), owner = new Browser();

    expect((await attacker.signUp(email, 'Attacker-pass-111', { name: 'Mallory', referralCode: codes.a })).status).toBe(200);
    expect(await referral(email)).toEqual({ partnerId: partners.a });
    const attackersCode = await latestCode(email);

    expect((await owner.signUp(email, 'Owner-pass-22222', { name: 'Olivia', referralCode: codes.b })).status).toBe(200);
    expect(await referral(email)).toEqual({ partnerId: partners.b });
    // The code sent for the first registration no longer works.
    const fresh = await latestCode(email);
    if (fresh !== attackersCode) expect((await owner.verify(email, attackersCode)).status).toBe(400);

    expect((await owner.verify(email, fresh)).status).toBe(200);
    expect((await owner.me())?.user.email).toBe(email);
    expect(await passwordStatus(email, 'Attacker-pass-111')).toBe(401);
    expect(await passwordStatus(email, 'Owner-pass-22222')).toBe(200);
    expect(await referral(email)).toEqual({ partnerId: partners.b });
    expect(await prisma.user.findUnique({ where: { email }, select: { name: true, referralCode: true } })).toEqual({ name: 'Olivia', referralCode: codes.b });
  });

  it('a sign-up slipped in after the owner\'s is wiped when the owner confirms', async () => {
    const email = addr();
    const attacker = new Browser(), owner = new Browser();
    await attacker.signUp(email, 'Attacker-pass-111', { referralCode: codes.a });
    await owner.signUp(email, 'Owner-pass-22222');
    await attacker.signUp(email, 'Attacker-pass-333', { referralCode: codes.a });
    expect(await referral(email)).toEqual({ partnerId: partners.a });

    // The newest code went to the owner's inbox; they confirm from their browser.
    expect((await owner.verify(email, await latestCode(email))).status).toBe(200);
    expect((await owner.me())?.user.email).toBe(email);
    expect(await passwordStatus(email, 'Attacker-pass-333')).toBe(401);
    expect(await passwordStatus(email, 'Attacker-pass-111')).toBe(401);
    // Their own password was overwritten too; "Forgot password" sets a new one.
    expect(await passwordStatus(email, 'Owner-pass-22222')).toBe(401);
    expect(await referral(email)).toBeNull();
    expect(await prisma.user.findUnique({ where: { email }, select: { referralCode: true, emailVerified: true } })).toEqual({ referralCode: null, emailVerified: true });
  });

  it('confirming a squatted address from another browser wipes the squatter\'s password and referral', async () => {
    const email = addr();
    const attacker = new Browser(), owner = new Browser();
    await attacker.signUp(email, 'Attacker-pass-111', { referralCode: codes.a });
    const id = (await prisma.user.findUniqueOrThrow({ where: { email } })).id;
    // Pretend the squatter is somehow signed in already: that session must not survive.
    await prisma.session.create({ data: { userId: id, token: `${tag}-stale-${n}`, expiresAt: new Date(Date.now() + DAY) } });

    expect((await owner.call('/email-otp/send-verification-otp', { email, type: 'email-verification' })).status).toBe(200);
    expect((await owner.verify(email, await latestCode(email))).status).toBe(200);
    expect((await owner.me())?.user.id).toBe(id);
    expect(await passwordStatus(email, 'Attacker-pass-111')).toBe(401);
    expect(await referral(email)).toBeNull();
    expect(await prisma.session.count({ where: { userId: id, token: { startsWith: `${tag}-stale` } } })).toBe(0);
    // The click/code is free again and nothing points at the partner.
    expect(await prisma.referralClick.count({ where: { convertedUserId: id } })).toBe(0);
  });

  it('a normal sign-up confirmed in the same browser keeps its password and referral', async () => {
    const email = addr();
    const me = new Browser();
    expect((await me.signUp(email, 'My-own-pass-4444', { referralCode: codes.a })).status).toBe(200);
    expect((await me.verify(email, await latestCode(email))).status).toBe(200);
    expect((await me.me())?.user.email).toBe(email);
    expect(await passwordStatus(email, 'My-own-pass-4444')).toBe(200);
    expect(await referral(email)).toEqual({ partnerId: partners.a });
  });

  it('signing in with the right password on another device moves the confirmation there', async () => {
    const email = addr();
    const laptop = new Browser(), phone = new Browser();
    await laptop.signUp(email, 'My-own-pass-5555', { referralCode: codes.b });

    expect((await phone.signIn(email, 'not-the-password')).status).toBe(401);
    expect((await phone.signIn(email, 'My-own-pass-5555')).status).toBe(403); // what /login sees
    await phone.call('/email-otp/send-verification-otp', { email, type: 'email-verification' });
    expect((await phone.verify(email, await latestCode(email))).status).toBe(200);
    expect(await passwordStatus(email, 'My-own-pass-5555')).toBe(200);
    expect(await referral(email)).toEqual({ partnerId: partners.b });
  });

  it('a password reset by code on a squatted address keeps the new password and drops the referral', async () => {
    const email = addr();
    await new Browser().signUp(email, 'Attacker-pass-111', { referralCode: codes.a });
    const owner = new Browser();
    expect((await owner.call('/email-otp/request-password-reset', { email })).status).toBe(200);
    const otp = await latestCode(email, 'forget-password');
    expect((await owner.call('/email-otp/reset-password', { email, otp, password: 'Owner-reset-6666' })).status).toBe(200);
    expect(await passwordStatus(email, 'Owner-reset-6666')).toBe(200);
    expect(await passwordStatus(email, 'Attacker-pass-111')).toBe(401);
    expect(await referral(email)).toBeNull();
  });

  it('a sign-up for a confirmed address changes nothing', async () => {
    const email = addr();
    const me = new Browser();
    await me.signUp(email, 'My-own-pass-7777', { referralCode: codes.a });
    await me.verify(email, await latestCode(email));
    expect((await new Browser().signUp(email, 'Attacker-pass-111', { referralCode: codes.b })).status).toBe(200);
    expect(await passwordStatus(email, 'My-own-pass-7777')).toBe(200);
    expect(await passwordStatus(email, 'Attacker-pass-111')).toBe(401);
    expect(await referral(email)).toEqual({ partnerId: partners.a });
  });

  it('keeps the verification-link path shut', async () => {
    expect((await new Browser().call('/verify-email?token=x', undefined, 'GET')).status).toBe(404);
  });

  it('removes stale unconfirmed sign-ups, after which Google sign-in for the address works', async () => {
    const email = addr();
    await new Browser().signUp(email, 'Attacker-pass-111', { referralCode: codes.a });
    const squat = await prisma.user.findUniqueOrThrow({ where: { email } });
    const fresh = addr();
    await new Browser().signUp(fresh, 'Waiting-pass-888');

    const { handleOAuthUserInfo } = await import('better-auth/oauth2');
    const c = { context: await auth.$context } as unknown as Parameters<typeof handleOAuthUserInfo>[0];
    const google = () => handleOAuthUserInfo(c, {
      userInfo: { id: `g-${squat.id}`, email, name: 'Olivia', emailVerified: true, image: null },
      account: { providerId: 'google', accountId: `g-${squat.id}` },
    } as Parameters<typeof handleOAuthUserInfo>[1]);
    expect((await google()).error).toBe('account not linked');

    const old = new Date(Date.now() - 4 * DAY);
    await prisma.$executeRaw`UPDATE "user" SET "createdAt" = ${old}, "updatedAt" = ${old} WHERE id = ${squat.id}`;
    expect(await purge()).toBeGreaterThanOrEqual(1);
    expect(await prisma.user.findUnique({ where: { id: squat.id } })).toBeNull();
    expect(await prisma.user.findUnique({ where: { email: fresh } })).not.toBeNull(); // too new to touch

    const r = await google();
    expect(r.error).toBeNull();
    expect(r.data?.user).toMatchObject({ email, emailVerified: true });
    expect(r.data!.user.id).not.toBe(squat.id);
    expect(await referral(email)).toBeNull();
  });
});

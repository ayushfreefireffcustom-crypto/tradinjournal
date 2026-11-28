// Email sign-ups nobody has confirmed yet.
//
// better-auth writes the user, its password and (through our create hook) the
// partner referral when the form is sent — before anyone has shown they own the
// address. A second sign-up for the same address gets a made-up "success" and
// changes nothing. Left like that, whoever registered first would own the account
// the moment the real owner typed the emailed code. Three rules stop that:
//
//  1. A new sign-up for an address nobody has confirmed replaces the pending one:
//     new password, name and referral, and the old code stops working.
//  2. The browser that made the latest registration gets a cookie. When the
//     address is confirmed without it, everything the registration set goes: the
//     password becomes random, the referral is deleted, sessions end. Whoever
//     confirmed stays signed in and can set a password with "Forgot password".
//     Signing in with the right password to an unconfirmed account moves the
//     cookie to that browser (only the latest registrant knows that password).
//  3. Addresses still unconfirmed after a few days are deleted, so a squatted
//     address frees up and Google sign-in for it works again.
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { prisma } from '@tradinjournal/db';
import { env } from '@tradinjournal/config';
import { logger } from '@tradinjournal/logger';
import { attributeNewUser } from '../modules/partners/attribution.service.js';
import { geocodeUserIfNeeded } from '../modules/me/location.service.js';

/** How long an unconfirmed sign-up is kept (and its browser cookie lives). */
export const PENDING_SIGNUP_TTL_MS = 3 * 86_400_000;

const BIND_COOKIE = 'signup_bind';
const bindingId = (userId: string) => `signup-binding-${userId}`;
/** emailOTP plugin's identifier for email-verification codes. */
const otpId = (email: string) => `email-verification-otp-${email}`;

/** The parts of a better-auth endpoint context used here. */
export interface PendingSignupCtx {
  path?: string;
  body?: unknown;
  headers?: Headers;
  request?: Request;
  context: {
    secret: string;
    password: { hash(password: string): Promise<string> };
    createAuthCookie(name: string, attrs?: { maxAge?: number }): { name: string; attributes: Record<string, unknown> };
  };
  getSignedCookie(name: string, secret: string): Promise<string | null | false | undefined>;
  setSignedCookie(name: string, value: string, secret: string, attrs?: Record<string, unknown>): Promise<unknown>;
  setCookie(name: string, value: string, attrs?: Record<string, unknown>): unknown;
}

const str = (v: unknown, max = 200): string | null => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);
const field = (body: unknown, key: string): unknown => (body && typeof body === 'object' ? (body as Record<string, unknown>)[key] : undefined);

function cookieHeader(ctx: PendingSignupCtx): string | null {
  return ctx.headers?.get('cookie') ?? ctx.request?.headers.get('cookie') ?? null;
}

/** Marks this browser as the one that made the latest registration for `userId`. */
export async function bindBrowser(ctx: PendingSignupCtx, userId: string): Promise<void> {
  const nonce = randomBytes(24).toString('base64url');
  await prisma.$transaction([
    prisma.verification.deleteMany({ where: { identifier: bindingId(userId) } }),
    // Outlives the cookie a little; the clean-up job removes it with the user.
    prisma.verification.create({ data: { identifier: bindingId(userId), value: nonce, expiresAt: new Date(Date.now() + PENDING_SIGNUP_TTL_MS + 86_400_000) } }),
  ]);
  const c = ctx.context.createAuthCookie(BIND_COOKIE, { maxAge: PENDING_SIGNUP_TTL_MS / 1000 });
  await ctx.setSignedCookie(c.name, nonce, ctx.context.secret, c.attributes);
}

/** True when this request carries the cookie of the latest registration for `userId`. */
export async function isBoundBrowser(ctx: PendingSignupCtx, userId: string): Promise<boolean> {
  const c = ctx.context.createAuthCookie(BIND_COOKIE);
  const got = await ctx.getSignedCookie(c.name, ctx.context.secret).catch(() => null);
  if (!got) return false;
  const row = await prisma.verification.findFirst({ where: { identifier: bindingId(userId) }, orderBy: { createdAt: 'desc' }, select: { value: true } });
  if (!row) return false;
  const a = Buffer.from(got), b = Buffer.from(row.value);
  return a.length === b.length && timingSafeEqual(a, b);
}

async function dropBinding(ctx: PendingSignupCtx, userId: string): Promise<void> {
  await prisma.verification.deleteMany({ where: { identifier: bindingId(userId) } });
  const c = ctx.context.createAuthCookie(BIND_COOKIE);
  ctx.setCookie(c.name, '', { ...c.attributes, maxAge: 0 });
}

/** Deletes a referral made before the email was confirmed, and frees its click. */
async function dropReferral(userId: string): Promise<void> {
  await prisma.$transaction([
    prisma.referralClick.updateMany({ where: { convertedUserId: userId }, data: { convertedUserId: null } }),
    prisma.referral.deleteMany({ where: { userId } }),
  ]);
}

/**
 * After a sign-up for an address that already has an unconfirmed account
 * (better-auth answered with a fake success): the new submission takes over.
 */
export async function replacePendingSignup(ctx: PendingSignupCtx, user: { id: string; email: string }): Promise<void> {
  const body = ctx.body;
  const password = field(body, 'password');
  if (typeof password !== 'string') return;
  const hash = await ctx.context.password.hash(password);
  const referralCode = str(field(body, 'referralCode'), 64);

  const cred = await prisma.account.findFirst({ where: { userId: user.id, providerId: 'credential' }, select: { id: true } });
  await prisma.$transaction([
    cred
      ? prisma.account.update({ where: { id: cred.id }, data: { password: hash } })
      : prisma.account.create({ data: { userId: user.id, accountId: user.id, providerId: 'credential', password: hash } }),
    prisma.user.update({
      where: { id: user.id },
      data: {
        name: str(field(body, 'name')) ?? '',
        image: str(field(body, 'image'), 2000),
        referralCode,
        country: str(field(body, 'country'), 80),
        city: str(field(body, 'city'), 120),
        postalCode: str(field(body, 'postalCode'), 20),
        lat: null, lng: null, locationUpdatedAt: null,
      },
    }),
    // Nobody can sign in to an unconfirmed account, so any session is stale.
    prisma.session.deleteMany({ where: { userId: user.id } }),
    // The emailOTP plugin's after-hook (it runs after ours) sends the new code.
    prisma.verification.deleteMany({ where: { identifier: otpId(user.email) } }),
  ]);

  if (env.PARTNER_PROGRAM_ENABLED) {
    await dropReferral(user.id);
    await attributeNewUser({ id: user.id, referralCode }, cookieHeader(ctx));
  }
  void geocodeUserIfNeeded(user.id).catch(() => {});
  logger.info('[auth] pending sign-up replaced by a new one', { userId: user.id });
}

/**
 * better-auth's `user.update.before` hook, for an update that sets
 * emailVerified: true. When the account was unconfirmed and the request doesn't
 * come from the browser that registered it, wipes what the registration set.
 * Returns extra fields to write with the update.
 */
export async function onEmailConfirmed(
  data: Record<string, unknown>,
  ctx: PendingSignupCtx | null | undefined,
): Promise<Record<string, unknown>> {
  if (data.emailVerified !== true || !ctx) return {};
  const raw = typeof data.email === 'string' ? data.email : field(ctx.body, 'email');
  if (typeof raw !== 'string') {
    logger.warn('[auth] email confirmed on a path that names no address; pending sign-up not checked', { path: ctx.path });
    return {};
  }
  const user = await prisma.user.findUnique({ where: { email: raw.trim().toLowerCase() }, select: { id: true, emailVerified: true } });
  if (!user || user.emailVerified) return {};

  const bound = await isBoundBrowser(ctx, user.id);
  await dropBinding(ctx, user.id);
  // Nobody could sign in before this, so no session belongs to the person confirming.
  await prisma.session.deleteMany({ where: { userId: user.id } });
  if (bound) return {};

  // A password reset by code has just set the owner's own password: keep that one.
  if (ctx.path !== '/email-otp/reset-password') {
    const hash = await ctx.context.password.hash(randomBytes(32).toString('base64url'));
    await prisma.account.updateMany({ where: { userId: user.id, providerId: 'credential' }, data: { password: hash } });
  }
  await dropReferral(user.id);
  logger.warn('[auth] email confirmed outside the registering browser; pending sign-up wiped', { userId: user.id, path: ctx.path });
  return { referralCode: null, image: null };
}

/** Deletes sign-ups nobody confirmed within PENDING_SIGNUP_TTL_MS. */
export async function purgeStalePendingSignups(now = Date.now(), limit = 500): Promise<number> {
  const cutoff = new Date(now - PENDING_SIGNUP_TTL_MS);
  const stale = await prisma.user.findMany({
    where: { emailVerified: false, createdAt: { lt: cutoff }, updatedAt: { lt: cutoff }, partner: { is: null } },
    select: { id: true },
    take: limit,
  });
  if (!stale.length) return 0;
  const ids = stale.map(u => u.id);
  const [, , gone] = await prisma.$transaction([
    prisma.referralClick.updateMany({ where: { convertedUserId: { in: ids } }, data: { convertedUserId: null } }),
    prisma.verification.deleteMany({ where: { identifier: { in: ids.map(bindingId) } } }),
    prisma.user.deleteMany({ where: { id: { in: ids }, emailVerified: false } }),
  ]);
  if (gone.count) logger.info('[auth] removed unconfirmed sign-ups', { count: gone.count });
  return gone.count;
}

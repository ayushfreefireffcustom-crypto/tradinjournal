import type { Request, Response, NextFunction } from 'express';
import { UnauthorizedError } from '../errors.js';
import { assertPlatformAccess } from '../../modules/admin/access.service.js';
import { isAdmin } from '../../lib/admin.js';
import { isMaintenanceEnabled } from '../../modules/admin/settings.service.js';
import { MaintenanceError } from '../errors.js';
import { env } from '@tradinjournal/config';

/**
 * Enforces platform access rules after requireAuth.
 * Admins bypass maintenance and access checks.
 * When PLATFORM_ACCESS_ENABLED is false, only maintenance is enforced.
 */
// A page fires several gated requests at once, and each full check is ~8 queries
// (plus a possible activity recount). Remember a PASS for a minute per user and
// share in-flight checks; failures are never cached, so someone who just became
// eligible gets in immediately. Revocations made here (grant revoked) clear the user's
// entry at once; anything else takes effect within PASS_TTL_MS. A pass that rests on a
// running preview is remembered only until that preview ends.
const PASS_TTL_MS = 60_000;
const passes = new Map<string, number>();
const inflight = new Map<string, Promise<void>>();

async function checkAccessCached(userId: string, email: string, requireActivity: boolean): Promise<void> {
  const key = `${userId}:${requireActivity ? 'a' : 'n'}`;
  const until = passes.get(key);
  if (until && until > Date.now()) return;
  let p = inflight.get(key);
  if (!p) {
    p = assertPlatformAccess(userId, email, { requireActivity })
      .then((passForMs) => {
        passes.set(key, Date.now() + Math.max(0, Math.min(PASS_TTL_MS, passForMs ?? PASS_TTL_MS)));
        if (passes.size > 50_000) for (const [k, t] of passes) if (t <= Date.now()) passes.delete(k);
      })
      .finally(() => inflight.delete(key));
    inflight.set(key, p);
  }
  return p;
}

/** Test hook. */
export function clearAccessPassCache(): void { passes.clear(); }

/** Forget a user's remembered pass (their access was just taken away). */
export function clearAccessPassFor(userId: string): void {
  passes.delete(`${userId}:a`);
  passes.delete(`${userId}:n`);
}

export async function requirePlatformAccess(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const user = res.locals.user;
    if (!user?.id || !user.email) {
      next(new UnauthorizedError());
      return;
    }

    if (isAdmin(user.email)) {
      next();
      return;
    }

    const maintenance = await isMaintenanceEnabled();
    if (maintenance) {
      const { getMaintenanceMode } = await import('../../modules/admin/settings.service.js');
      const mode = await getMaintenanceMode();
      next(new MaintenanceError(mode.message ?? undefined, mode.message ?? undefined));
      return;
    }

    if (!env.PLATFORM_ACCESS_ENABLED) {
      next();
      return;
    }

    // Elefin required everywhere; trade activity required except on the user's broker
    // accounts (so an inactive user can connect or fix them) and their notifications.
    // Matched on the exact mount, never a substring of the path.
    const mount = req.baseUrl || '';
    const accountsRoute = mount === '/api/accounts';
    const allowWithoutActivity = accountsRoute || mount === '/api/notifications';

    // Broker mode: connecting an Elefin MT5 account IS the check, so a locked-out user
    // must still reach their accounts (list, connect, remove) to get in. Partner mode too:
    // a partner confirms the MT5 account they find on their client list.
    if (accountsRoute && (env.ELEFIN_VERIFY_MODE === 'broker' || env.ELEFIN_VERIFY_MODE === 'partner')) {
      next();
      return;
    }

    await checkAccessCached(user.id, user.email, !allowWithoutActivity);
    next();
  } catch (err) {
    next(err);
  }
}

/** Shorthand: requireAuth + requirePlatformAccess for protected app routes. */
export { requireAuth } from './require-auth.js';

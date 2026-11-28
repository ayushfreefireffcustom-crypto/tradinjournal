export type PlatformAccessStatus =
  | 'FULL_ACCESS'
  | 'ELEFIN_REQUIRED'
  | 'INACTIVE'
  | 'MAINTENANCE';

export interface AccessStatusDto {
  status: PlatformAccessStatus;
  source: 'MANUAL_GRANT' | 'ELEFIN_VERIFIED' | null;
  elefinStatus: 'PENDING' | 'VERIFIED' | 'FAILED';
  activityStatus: 'UNKNOWN' | 'ACTIVE' | 'INACTIVE';
  tradeCount7d: number;
  minTradesRequired: number;
  activityWindowDays: number;
  isAdmin: boolean;
  /** The caller's partner record status, or null when they aren't a partner. */
  partnerStatus: 'PENDING' | 'ACTIVE' | 'SUSPENDED' | 'REVOKED' | null;
  /** 'broker' = connect an MT5 account on an Elefin server; 'api' = Elefin's partner API check. */
  elefinCheck?: 'broker' | 'partner' | 'api';
  maintenance: { enabled: boolean; message: string | null };
  /** Soft gate (preview / waiting on Elefin / locked behind the popup); null when it doesn't apply. */
  gate?: AccessGate | null;
}

/**
 * preview  — the app works for `endsInSec` more seconds, then the popup locks it (no partner,
 *            or Elefin said no to their partner);
 * checking — joined through a partner; in while Elefin hasn't said no;
 * blocked  — the popup locks the app (status is ELEFIN_REQUIRED).
 */
export interface AccessGate {
  state: 'preview' | 'checking' | 'blocked';
  reason: 'not_registered' | 'not_under_ib' | 'on_hold' | 'unconfirmed' | null;
  endsInSec: number | null;
  previewMinutes: number;
  partner: { name: string; code: string | null } | null;
  signupUrl: string | null;
  checkedAt: string | null;
}

export interface VerifyElefinInput {
  email?: string;
  mt5Login?: number;
}

export interface ActivityCheckResult {
  active: boolean;
  tradeCount7d: number;
  minTradesRequired: number;
  activityWindowDays: number;
}

export interface MaintenanceModeDto {
  enabled: boolean;
  message: string | null;
  toggledBy: string | null;
  toggledAt: string | null;
}

const USE_MOCKS = process.env.NEXT_PUBLIC_USE_MOCKS === 'true';
const API = USE_MOCKS ? '' : (process.env.NEXT_PUBLIC_API_URL || '');
const P = USE_MOCKS ? '/data' : '/api';

async function req<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API}${path}`, {
    ...(USE_MOCKS ? {} : { credentials: 'include' as const }),
    headers: { 'Content-Type': 'application/json', ...init?.headers },
    ...init,
  });
  const json = await res.json();
  if (!res.ok) {
    const err = new Error(json?.error?.message ?? `Request failed: ${res.status}`) as Error & { code?: string };
    err.code = json?.error?.code;
    throw err;
  }
  return json.data as T;
}

export const accessApi = {
  status: () => req<AccessStatusDto>(`${P}/access/status`),
  verifyElefin: (body: VerifyElefinInput) =>
    req<AccessStatusDto>(`${P}/access/verify-elefin`, { method: 'POST', body: JSON.stringify(body) }),
  checkActivity: () => req<ActivityCheckResult>(`${P}/access/check-activity`, { method: 'POST' }),
  maintenance: () => req<MaintenanceModeDto>(`${P}/access/maintenance`),
};

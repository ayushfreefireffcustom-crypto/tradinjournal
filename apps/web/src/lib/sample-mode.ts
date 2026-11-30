'use client';

// Sample mode: a trader with no broker opens a page built from their own trades
// (dashboard, trade log, analytics, calendar, journal, coach) and sees that page for real,
// running on the app's built-in sample data (the /data/* routes), instead of an empty
// screen. Only reads of their account data are redirected; anything that would save
// (a journal note, a sync, a coach message) is refused with a short note. Everything else
// (market data, notifications, access) still talks to the real API.
import { clearAccountsCache } from '@/lib/use-accounts';

export const SAMPLE_PAGES: Record<string, string> = {
  '/dashboard': 'Sample dashboard. Yours fills in once MT5 is connected.',
  '/trades': 'Sample trades. Your MT5 history lands here, graded.',
  '/analytics': 'Sample numbers. Yours come from your own trades.',
  '/calendar': 'Sample month. Your days fill in from MT5.',
  '/journal': 'Sample journal. Your own trades get reviewed here.',
  '/coach': 'Sample chat. The coach answers from your trades.',
};

const ACCOUNT_DATA = /^\/api\/(accounts|trades|insights|journal|ai|trade-data)(\/|$)/;
const API_URL = process.env.NEXT_PUBLIC_API_URL || '';

let active = false;
let realFetch: typeof fetch | null = null;

function install(): void {
  if (realFetch || typeof window === 'undefined') return;
  realFetch = window.fetch.bind(window);
  const apiOrigin = API_URL ? new URL(API_URL, window.location.href).origin : window.location.origin;
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const go = realFetch!;
    if (!active) return go(input, init);
    const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const u = new URL(raw, window.location.href);
    if ((u.origin !== apiOrigin && u.origin !== window.location.origin) || !ACCOUNT_DATA.test(u.pathname)) return go(input, init);
    const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
    // Connecting their first broker (e.g. an Elefin demo account from the access popup) is real.
    if (method === 'POST' && /^\/api\/accounts\/?$/.test(u.pathname)) return go(input, init);
    // Sparkline paths are computed by a POST that only reads.
    const readOnlyPost = method === 'POST' && /^\/api\/insights\/tradelog\/paths$/.test(u.pathname);
    if (method !== 'GET' && !readOnlyPost) {
      return new Response(JSON.stringify({ error: { code: 'SAMPLE_DATA', message: 'This is sample data. Connect MT5 to work with your own trades.' } }), { status: 403, headers: { 'Content-Type': 'application/json' } });
    }
    return go(`/data${u.pathname.slice(4)}${u.search}`, { method, headers: { 'Content-Type': 'application/json' }, ...(readOnlyPost ? { body: init?.body } : {}) });
  };
}

/** The fetch that never goes through sample mode (for checking the real broker list). */
export function liveFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  return (realFetch ?? fetch)(input, init);
}

export function isSampleMode(): boolean { return active; }

/** Turn sample mode on or off. Clears the cached broker list so no page mixes the two. */
export function setSampleMode(on: boolean): void {
  if (on === active) return;
  install();
  active = on;
  clearAccountsCache();
}

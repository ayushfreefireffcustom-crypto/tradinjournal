import { ok } from '@/lib/mock-data';
const g = globalThis as unknown as { __loc?: Record<string, unknown> };
const loc = () => (g.__loc ??= { country: 'IN', city: 'Raipur', postalCode: '492001', lat: null, lng: null, locationUpdatedAt: new Date().toISOString(), complete: true, name: 'Demo Trader', phone: '+919876543210', contactComplete: true });
export function GET() { return ok(loc()); }
export async function PATCH(req: Request) { const b = await req.json().catch(() => ({})); Object.assign(loc(), b, { complete: true, contactComplete: true }); return ok(loc()); }

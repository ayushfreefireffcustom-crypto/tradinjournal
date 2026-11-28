import { describe, expect, it } from 'vitest';
import { decideSoftGate, type SoftGateFacts } from '../soft-gate.js';

const NOW = Date.parse('2026-11-27T12:00:00Z');
const facts = (over: Partial<SoftGateFacts> = {}): SoftGateFacts => ({
  now: NOW, previewMinutes: 3, previewStartedAt: null, partner: null, verdict: null, checkedAt: null, signupUrl: 'https://example.test/join',
  checkGraceMinutes: 60, linkedAt: null, ...over,
});

describe('decideSoftGate', () => {
  it('no partner, first visit: in, with the whole preview left', () => {
    const d = decideSoftGate(facts());
    expect(d.pass).toBe(true);
    expect(d.gate).toMatchObject({ state: 'preview', reason: 'not_registered', endsInSec: 180, signupUrl: 'https://example.test/join' });
  });

  it('no partner, preview running: counts down from the first visit', () => {
    const d = decideSoftGate(facts({ previewStartedAt: NOW - 100_500 }));
    expect(d.pass).toBe(true);
    expect(d.gate.endsInSec).toBe(80);
  });

  it('no partner, preview over: blocked as not registered', () => {
    const d = decideSoftGate(facts({ previewStartedAt: NOW - 180_000 }));
    expect(d.pass).toBe(false);
    expect(d.gate).toMatchObject({ state: 'blocked', reason: 'not_registered', endsInSec: null });
  });

  it('partner, not asked yet: in while checking, for the grace period from their first visit', () => {
    const p = { name: 'Amrev', code: 'AMREVX' };
    const first = decideSoftGate(facts({ partner: p }));
    expect(first.pass).toBe(true);
    expect(first.gate).toMatchObject({ state: 'checking', reason: null, partner: p });
    // 59 minutes in (past the 3-minute preview, inside the 60-minute grace): still in.
    expect(decideSoftGate(facts({ partner: p, previewStartedAt: NOW - 59 * 60_000, linkedAt: NOW - 59 * 60_000 })).pass).toBe(true);
  });

  it('partner, still no answer after the grace period: locked as unconfirmed', () => {
    for (const ago of [60 * 60_000, 86_400_000]) {
      const d = decideSoftGate(facts({ partner: { name: 'A', code: 'A' }, previewStartedAt: NOW - ago, linkedAt: NOW - ago }));
      expect(d.pass).toBe(false);
      expect(d.gate).toMatchObject({ state: 'blocked', reason: 'unconfirmed', endsInSec: null });
    }
  });

  it('a partner code typed after the preview ran out does not let them back in', () => {
    // First visit 5 minutes ago, preview (3 min) over, code entered a second ago, Elefin not asked yet.
    const d = decideSoftGate(facts({ partner: { name: 'A', code: 'A' }, previewStartedAt: NOW - 5 * 60_000, linkedAt: NOW - 1000 }));
    expect(d.pass).toBe(false);
    expect(d.gate).toMatchObject({ state: 'blocked', reason: 'unconfirmed' });
    // The same code typed while the preview was still running is an ordinary referral.
    expect(decideSoftGate(facts({ partner: { name: 'A', code: 'A' }, previewStartedAt: NOW - 5 * 60_000, linkedAt: NOW - 4 * 60_000 })).pass).toBe(true);
  });

  it('partner, Elefin pending or manual review: in during the grace period, locked after', () => {
    for (const status of ['PENDING', 'MANUAL_REVIEW']) {
      expect(decideSoftGate(facts({ partner: { name: 'A', code: 'A' }, verdict: { status, signal: null } })).pass).toBe(true);
      expect(decideSoftGate(facts({ partner: { name: 'A', code: 'A' }, verdict: { status, signal: null }, previewStartedAt: NOW - 61 * 60_000 })).gate).toMatchObject({ state: 'blocked', reason: 'unconfirmed' });
    }
  });

  it('partner, Elefin says not under the IB but the preview is running: in, counting down', () => {
    const d = decideSoftGate(facts({ partner: { name: 'A', code: 'A' }, verdict: { status: 'NOT_FOUND', signal: 'elefin-none' }, previewStartedAt: NOW - 60_000 }));
    expect(d.pass).toBe(true);
    expect(d.gate).toMatchObject({ state: 'preview', reason: 'not_under_ib', endsInSec: 120 });
  });

  it('partner, Elefin says not under the IB and the preview is over: blocked', () => {
    const d = decideSoftGate(facts({ partner: { name: 'A', code: 'A' }, verdict: { status: 'NOT_FOUND', signal: 'elefin-none' }, checkedAt: NOW - 1000, previewStartedAt: NOW - 180_000 }));
    expect(d.pass).toBe(false);
    expect(d.gate).toMatchObject({ state: 'blocked', reason: 'not_under_ib', checkedAt: new Date(NOW - 1000).toISOString() });
  });

  it('partner, Elefin account suspended or inactive: blocked as on hold', () => {
    for (const signal of ['elefin-suspended', 'elefin-inactive']) {
      expect(decideSoftGate(facts({ partner: { name: 'A', code: 'A' }, verdict: { status: 'NOT_FOUND', signal }, previewStartedAt: NOW - 200_000 })).gate).toMatchObject({ state: 'blocked', reason: 'on_hold' });
    }
  });

  it('partner, an admin rejected them: blocked', () => {
    expect(decideSoftGate(facts({ partner: { name: 'A', code: 'A' }, verdict: { status: 'REJECTED', signal: null }, previewStartedAt: NOW - 200_000 })).pass).toBe(false);
  });
});

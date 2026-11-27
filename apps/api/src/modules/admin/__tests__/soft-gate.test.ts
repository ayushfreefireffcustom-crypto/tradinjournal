import { describe, expect, it } from 'vitest';
import { decideSoftGate, type SoftGateFacts } from '../soft-gate.js';

const NOW = Date.parse('2026-11-27T12:00:00Z');
const facts = (over: Partial<SoftGateFacts> = {}): SoftGateFacts => ({
  now: NOW, previewMinutes: 3, previewStartedAt: null, partner: null, verdict: null, checkedAt: null, signupUrl: 'https://example.test/join', ...over,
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

  it('partner, not asked yet: in while checking, however long ago they arrived', () => {
    const d = decideSoftGate(facts({ partner: { name: 'Amrev', code: 'AMREVX' }, previewStartedAt: NOW - 86_400_000 }));
    expect(d.pass).toBe(true);
    expect(d.gate).toMatchObject({ state: 'checking', reason: null, partner: { name: 'Amrev', code: 'AMREVX' } });
  });

  it('partner, Elefin pending or manual review: still in', () => {
    for (const status of ['PENDING', 'MANUAL_REVIEW']) {
      expect(decideSoftGate(facts({ partner: { name: 'A', code: 'A' }, verdict: { status, signal: null } })).pass).toBe(true);
    }
  });

  it('partner, Elefin says not under the IB: blocked', () => {
    const d = decideSoftGate(facts({ partner: { name: 'A', code: 'A' }, verdict: { status: 'NOT_FOUND', signal: 'elefin-none' }, checkedAt: NOW - 1000 }));
    expect(d.pass).toBe(false);
    expect(d.gate).toMatchObject({ state: 'blocked', reason: 'not_under_ib', checkedAt: new Date(NOW - 1000).toISOString() });
  });

  it('partner, Elefin account suspended or inactive: blocked as on hold', () => {
    for (const signal of ['elefin-suspended', 'elefin-inactive']) {
      expect(decideSoftGate(facts({ partner: { name: 'A', code: 'A' }, verdict: { status: 'NOT_FOUND', signal } })).gate.reason).toBe('on_hold');
    }
  });

  it('partner, an admin rejected them: blocked', () => {
    expect(decideSoftGate(facts({ partner: { name: 'A', code: 'A' }, verdict: { status: 'REJECTED', signal: null } })).pass).toBe(false);
  });
});

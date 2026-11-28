// Soft access gate (ACCESS_SOFT_GATE, partner mode). Everyone gets in first; a popup then
// locks the app:
//   - no partner: once their free preview (ACCESS_PREVIEW_MINUTES from the first visit)
//     is over, until Elefin confirms them under the IB;
//   - joined through a partner: once Elefin has said they aren't under the IB (or their
//     account there is on hold) and their preview is over. While Elefin hasn't answered
//     they're in, but only for ACCESS_CHECK_GRACE_MINUTES from their first visit, and
//     only if they were linked to the partner before their preview ran out: a trader who
//     types a partner code after being locked stays locked until Elefin confirms them.
// This file only decides; access.service gathers the facts and applies the answer.
import type { AccessGateDto } from '@tradinjournal/contracts';

export const HELD = new Set(['elefin-suspended', 'elefin-inactive']);
/** Elefin's (or an admin's) "no" for the trader under their partner. */
const REFUSED = new Set(['NOT_FOUND', 'REJECTED']);

export interface SoftGateFacts {
  now: number;
  previewMinutes: number;
  /** First visit while they had no partner; null = this is it. */
  previewStartedAt: number | null;
  /** Their partner, only while that partner is active. */
  partner: { name: string; code: string | null } | null;
  /** Elefin's answer about them under that partner (the trader-level row), if asked. */
  verdict: { status: string; signal: string | null } | null;
  checkedAt: number | null;
  signupUrl: string | null;
  /** How long "no answer from Elefin yet" lets a referred trader in, from their first visit. */
  checkGraceMinutes: number;
  /** When they were linked to that partner (signup, or a code typed later). */
  linkedAt: number | null;
}

export interface SoftGateDecision {
  /** In for now (the app works); false = the popup locks it. */
  pass: boolean;
  gate: AccessGateDto;
}

export function decideSoftGate(f: SoftGateFacts): SoftGateDecision {
  const base = {
    previewMinutes: f.previewMinutes,
    partner: f.partner,
    signupUrl: f.signupUrl,
    checkedAt: f.checkedAt != null ? new Date(f.checkedAt).toISOString() : null,
  };
  // Everyone gets the same preview from their first visit.
  const start = f.previewStartedAt ?? f.now;
  const left = start + f.previewMinutes * 60_000 - f.now;
  if (f.partner) {
    if (f.verdict && REFUSED.has(f.verdict.status)) {
      const reason = f.verdict.signal && HELD.has(f.verdict.signal) ? 'on_hold' : 'not_under_ib';
      // Elefin said no: they still get the rest of their preview, then the popup locks it.
      if (left > 0) return { pass: true, gate: { ...base, state: 'preview', reason, endsInSec: Math.ceil(left / 1000) } };
      return { pass: false, gate: { ...base, state: 'blocked', reason, endsInSec: null } };
    }
    // No answer yet (never asked, pending, or waiting for a manual review). Elefin is asked
    // within seconds of signup, so this is short; it must not be a way in on its own.
    const previewEnd = start + f.previewMinutes * 60_000;
    const lateCode = f.linkedAt != null && f.linkedAt > previewEnd;
    const graceLeft = start + Math.max(f.previewMinutes, f.checkGraceMinutes) * 60_000 - f.now;
    if (!lateCode && graceLeft > 0) return { pass: true, gate: { ...base, state: 'checking', reason: null, endsInSec: null } };
    return { pass: false, gate: { ...base, state: 'blocked', reason: 'unconfirmed', endsInSec: null } };
  }
  if (left > 0) {
    return { pass: true, gate: { ...base, state: 'preview', reason: 'not_registered', endsInSec: Math.ceil(left / 1000) } };
  }
  return { pass: false, gate: { ...base, state: 'blocked', reason: 'not_registered', endsInSec: null } };
}

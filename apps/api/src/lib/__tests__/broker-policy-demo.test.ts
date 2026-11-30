import { describe, expect, it, vi } from 'vitest';
vi.mock('@tradinjournal/config', () => ({ env: {} }));
vi.mock('@tradinjournal/db', () => ({ prisma: {} }));
const { isElefinServer, isDemoServer, isElefinLiveServer } = await import('../broker-policy.js');

describe('Elefin demo servers', () => {
  it('Elefin-Demo is an Elefin server (connectable) but not a live one', () => {
    expect(isElefinServer('Elefin-Demo')).toBe(true);
    expect(isDemoServer('Elefin-Demo')).toBe(true);
    expect(isElefinLiveServer('Elefin-Demo')).toBe(false);
  });
  it('Elefin-Trade is live; other brokers are neither', () => {
    expect(isElefinLiveServer('Elefin-Trade')).toBe(true);
    expect(isElefinLiveServer(' elefin-trade ')).toBe(true);
    expect(isElefinLiveServer('XMGlobal-MT5 10')).toBe(false);
    expect(isElefinServer('XMGlobal-Demo')).toBe(false);
  });
});

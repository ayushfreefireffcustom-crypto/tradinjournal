import { describe, expect, it, vi } from 'vitest';
vi.mock('@tradinjournal/config', () => ({ env: {} }));
vi.mock('@tradinjournal/db', () => ({ prisma: {} }));
const { isElefinServer, isDemoServer, isElefinLiveServer, isElefinDemoAccount, isElefinLiveAccount, demoFromVerify } = await import('../broker-policy.js');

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

  it('demo by MT5 trade mode: Elefin-Trade demos count as demo, never as live', () => {
    expect(isElefinDemoAccount({ server: 'Elefin-Trade', isDemo: true })).toBe(true);
    expect(isElefinLiveAccount({ server: 'Elefin-Trade', isDemo: true })).toBe(false);
    expect(isElefinLiveAccount({ server: 'Elefin-Trade', isDemo: false })).toBe(true);
    expect(isElefinDemoAccount({ server: 'XMGlobal-MT5 Demo', isDemo: true })).toBe(false);
  });

  it('what a verify stores: the bridge’s answer, else the server name, else unchanged', () => {
    expect(demoFromVerify({ server: 'Elefin-Trade', tradeMode: 'DEMO' })).toBe(true);
    expect(demoFromVerify({ server: 'Elefin-Trade', tradeMode: 'CONTEST' })).toBe(true);
    expect(demoFromVerify({ server: 'Elefin-Trade', tradeMode: 'REAL' })).toBe(false);
    expect(demoFromVerify({ server: 'Elefin-Demo', tradeMode: null })).toBe(true);
    expect(demoFromVerify({ server: 'Elefin-Trade' })).toBeUndefined();
  });
});

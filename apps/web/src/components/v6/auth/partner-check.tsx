'use client';

// Partner mode (ELEFIN_VERIFY_MODE=partner): TRADElogs is for Elefin traders confirmed as a
// TRADElogs partner's client. Being at Elefin isn't enough on its own. This screen shows the
// three steps as a chain of tiles (Partner → Elefin → TRADElogs) with the trader's real
// state, one short line, and the one thing they can do next.
import { useCallback, useEffect, useRef, useState, type CSSProperties, type FormEvent, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import Link from '@/components/v6/ui/link';
import { authClient } from '@/lib/auth-client';
import { accessApi, type AccessStatusDto } from '@/lib/access-api';
import { ibApi, type ClientAccess } from '@/lib/ib-api';
import { invalidateAccessCache, primeAccessCache } from '@/lib/use-platform-access';
import { ArrowRight, Check, ClockCountdown, Handshake, X } from '@phosphor-icons/react';
import Logo from '@/components/logo';
import LogoMark from '@/components/logo-mark';
import { ElefinMark } from '@/components/v6/brand/elefin-mark';
import { AuthError } from './auth-shell';
import '@/styles/v6/tokens.css';
import '@/styles/v6/components.css';
import '@/styles/v6/auth.css';
import ConnectBrokerModal from '@/components/connect-broker-modal';

type StepState = 'done' | 'now' | 'todo' | 'bad';
const first = (name: string) => name.trim().split(/\s+/)[0] || name;
const isElefin = (server: string) => /^elefin/i.test(server.trim());

export default function PartnerCheck({ status, onSignOut }: { status: AccessStatusDto | null; onSignOut: () => void }) {
  const router = useRouter();
  const { data: session } = authClient.useSession();
  const [d, setD] = useState<ClientAccess | null>(null);
  const [loadErr, setLoadErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const [connecting, setConnecting] = useState(false);
  const [waitedLong, setWaitedLong] = useState(false);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  const email = session?.user?.email ?? '';
  const emailOk = !!(session?.user as { emailVerified?: boolean } | undefined)?.emailVerified;

  /** Where the trader stands with their partner; a pass goes straight on. */
  const refresh = useCallback(async (askElefin = false): Promise<AccessStatusDto | null> => {
    try {
      const s = askElefin ? await accessApi.verifyElefin({ email }) : await accessApi.status();
      invalidateAccessCache();
      primeAccessCache(s);
      if (s.status === 'FULL_ACCESS') { router.replace('/dashboard'); return s; }
      if (s.status === 'INACTIVE') { router.replace('/access/inactive'); return s; }
      const a = await ibApi.access();
      if (alive.current) { setD(a); setLoadErr(''); }
      return s;
    } catch (e) {
      if (alive.current) setLoadErr(e instanceof Error ? e.message : 'Could not load your partner status.');
      return null;
    }
  }, [email, router]);

  useEffect(() => { void refresh(); }, [refresh]);

  const verifiedAcct = d?.accounts.find(a => a.status === 'VERIFIED' && a.brokerKey === 'elefin');
  const confirmed = d?.elefin?.status === 'VERIFIED' || !!verifiedAcct;
  // Elefin can only be asked when the partner has a working Elefin key.
  const canAsk = d?.partnerElefin !== false;
  const awaiting = !!d?.partner && !confirmed && !d.elefin && emailOk && canAsk;

  // Just linked, or Elefin hasn't answered yet: look again every 6 s for two minutes.
  useEffect(() => {
    if (!awaiting) return;
    setWaitedLong(false);
    const t = setInterval(() => void refresh(), 6000);
    const stop = setTimeout(() => { clearInterval(t); if (alive.current) setWaitedLong(true); }, 120_000);
    return () => { clearInterval(t); clearTimeout(stop); };
  }, [awaiting, refresh]);

  async function checkAgain() {
    setBusy(true); setNote('');
    const s = await refresh(true);
    if (alive.current) {
      setBusy(false);
      if (s && s.status === 'ELEFIN_REQUIRED') setNote('Not confirmed yet. Elefin is asked again at most every 10 minutes.');
    }
  }

  async function onConnected(acct: { server: string }) {
    setConnecting(false);
    setNote(isElefin(acct.server)
      ? `Connected. ${d?.partner ? first(d.partner.name) : 'Your partner'} can now find it on their Elefin client list.`
      : `${acct.server} isn’t an Elefin server. Connect the MT5 account you opened with Elefin.`);
    await refresh();
  }

  const partner = d?.partner;
  const who = partner ? first(partner.name) : 'your partner';
  const e = d?.elefin;
  const acctProblem = d?.accounts.find(a => a.brokerKey === 'elefin' && a.status !== 'VERIFIED' && a.status !== 'PENDING');
  const min = status?.minTradesRequired ?? 1;
  const days = status?.activityWindowDays ?? 30;

  // ── Where they stand, as one step of three: Partner → Elefin → TRADElogs ──
  type View = { at: 0 | 1 | 2; state: StepState; tone: 'ok' | 'warn' | 'bad'; title: string; sub: ReactNode; spin?: boolean };
  const v: View = !partner
    ? { at: 0, state: 'now', tone: 'warn', title: 'Link your partner', sub: 'Enter the code your partner gave you.' }
    : partner.status !== 'ACTIVE'
      ? { at: 0, state: 'bad', tone: 'bad', title: `${who} is paused`, sub: `Clients of ${who} can’t be confirmed right now.` }
      : confirmed
        ? { at: 2, state: 'done', tone: 'ok', title: 'You’re confirmed', sub: verifiedAcct ? `Found on ${who}’s Elefin client list.` : `Elefin lists you as ${who}’s client.` }
        : !emailOk
          ? { at: 1, state: 'now', tone: 'warn', title: 'Confirm your email', sub: <>Elefin is asked with <b>{email}</b>.</> }
          : e && e.status !== 'VERIFIED'
            ? { at: 1, state: 'bad', tone: 'bad', title: e.held ? 'On hold at Elefin' : 'Not found at Elefin', sub: e.reason ?? (e.held ? 'Your Elefin account is suspended or inactive.' : <>No <b>{email}</b> on {who}’s Elefin list.</>) }
            : acctProblem?.reason
              ? { at: 1, state: 'bad', tone: 'bad', title: 'Not confirmed yet', sub: acctProblem.reason }
              : !canAsk
                ? { at: 1, state: 'now', tone: 'warn', title: 'Connect your Elefin MT5', sub: `${who} finds you on their Elefin client list.` }
                : { at: 1, state: 'now', tone: 'warn', spin: true, title: 'Checking with Elefin', sub: waitedLong ? `Taking a while. Connecting your Elefin MT5 lets ${who} find you.` : 'Usually takes a few seconds.' };

  const tiles: Array<{ key: string; label: string; icon: ReactNode }> = [
    { key: 'partner', label: partner ? who : 'Partner', icon: <Handshake size={24} weight="bold" /> },
    { key: 'confirm', label: 'Elefin', icon: <ElefinMark size={30} /> },
    { key: 'trade', label: 'TRADElogs', icon: <LogoMark size={26} title="" /> },
  ];
  const tileState = (i: number): StepState => (i < v.at ? 'done' : i === v.at ? v.state : 'todo');

  return (
    <div className="v6 au-root au-st" data-testid="access-elefin-page">
      <header className="au-sthd">
        <Link href="/" className="au-logo" aria-label="TRADElogs home"><Logo height={24} /></Link>
        <button type="button" onClick={onSignOut} className="x-btn x-btn--sm">Sign out</button>
      </header>
      <main className="au-center">
        <section className={`pc-card t-${v.tone}`}>
          {loadErr && !d && <div className="au-stacts"><AuthError>{loadErr}</AuthError><button type="button" className="x-btn" onClick={() => void refresh()}>Try again</button></div>}
          {!d && !loadErr && <div className="pc-sk" aria-busy aria-label="Loading" />}
          {d && (
            <>
              <ol className="pc-chain" style={{ '--at': v.at } as CSSProperties} data-testid="partner-check-steps" aria-label="Your access">
                {tiles.map((t, i) => {
                  const st = tileState(i);
                  return (
                    <li key={t.key} className={`pc-node pc-node--${t.key} ${st}${i === v.at ? ' on' : ''}${i === v.at && v.spin ? ' spin' : ''}`} data-testid={`pc-${t.key}`} data-state={st} style={{ '--i': i } as CSSProperties}>
                      <span className="pc-tile">{t.icon}<i className="pc-badge" aria-hidden>{st === 'done' ? <Check size={11} weight="bold" /> : st === 'bad' ? <X size={10} weight="bold" /> : null}</i></span>
                      <small>{t.label}</small>
                    </li>
                  );
                })}
              </ol>
              <h1 className="pc-title">{v.title}</h1>
              <p className="pc-sub">{v.sub}</p>

              {!partner && d.canJoin && <JoinCode onJoined={a => { setD(a); setNote(''); }} />}
              {note && <p className="pc-note" role="status">{note}</p>}

              {partner && !confirmed && (
                <div className="pc-acts">
                  {!emailOk
                    ? <Link href="/verify" className="pc-b pc-b--hi">Confirm email</Link>
                    : <>
                      {canAsk && (
                        <button type="button" className="pc-b pc-b--hi" onClick={() => void checkAgain()} disabled={busy} data-testid="pc-check">{busy ? 'Checking…' : 'Check again'}</button>
                      )}
                      <button type="button" className={`pc-b${canAsk ? '' : ' pc-b--hi'}`} onClick={() => setConnecting(true)} data-testid="pc-connect">Connect Elefin MT5</button>
                    </>}
                </div>
              )}

              <footer className="pc-foot">
                <span className="pc-chip"><ClockCountdown size={13} weight="bold" aria-hidden />{min} trade / {days} days keeps you in</span>
                <Link href="/access" className="pc-link" data-testid="pc-partner-page">{partner ? 'Your partner page' : 'How partners work'}</Link>
              </footer>
            </>
          )}
        </section>
      </main>
      {connecting && <ConnectBrokerModal initialBroker="Elefin" onClose={() => setConnecting(false)} onConnected={a => void onConnected(a)} />}
    </div>
  );
}

/** No partner yet: type their code. */
function JoinCode({ onJoined }: { onJoined: (d: ClientAccess) => void }) {
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  async function submit(ev: FormEvent) {
    ev.preventDefault();
    const c = code.trim();
    if (!c) return;
    setBusy(true); setErr('');
    try { onJoined(await ibApi.join(c)); } catch (x) { setErr(x instanceof Error ? x.message : 'That code didn’t work.'); } finally { setBusy(false); }
  }
  return (
    <form className="pc-join" onSubmit={submit}>
      <div className={`pc-join-r${err ? ' is-err' : ''}`}>
        <input id="pc-code" className="pc-code" value={code} onChange={ev => setCode(ev.target.value.toUpperCase())} placeholder="PARTNER CODE" aria-label="Partner code"
          autoCapitalize="characters" autoComplete="off" spellCheck={false} maxLength={32} aria-invalid={err ? true : undefined} data-testid="pc-code" autoFocus />
        <button type="submit" className="pc-go" disabled={busy || !code.trim()} aria-label="Link partner" data-testid="pc-join">
          {busy ? <span className="pc-spin" aria-hidden /> : <ArrowRight size={20} weight="bold" />}
        </button>
      </div>
      {err && <AuthError>{err}</AuthError>}
    </form>
  );
}

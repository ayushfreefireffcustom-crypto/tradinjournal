'use client';

// The soft gate's popup (ACCESS_SOFT_GATE). It sits over the app, which stays visible behind
// a blur but can't be used (AppShell makes it inert). It locks for one of three reasons:
//   not_registered — no partner, and the free preview is over;
//   not_under_ib   — joined through a partner, but Elefin doesn't list them under the IB;
//   on_hold        — listed under the IB, but Elefin has the account suspended or inactive;
//   unconfirmed    — linked to a partner, but Elefin hasn't confirmed them yet (a code typed
//                    after the preview ended, or no answer within the grace period).
// The preview pill opens the same popup early (closable then).
// Drawn like the Partner access page: one small honest window of where they stand, with a
// dark bar at the bottom; heavy short headline, black pill buttons. No icon circles, no glow.
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { ArrowUpRight, Check, LockSimpleOpen, X } from '@phosphor-icons/react';
import { accessApi, type AccessGate as Gate, type AccessStatusDto } from '@/lib/access-api';
import { ibApi } from '@/lib/ib-api';
import { Cursor, Win } from '@/components/v6/account/access-art';
import '@/styles/v6/access.css';
import '@/styles/v6/gate.css';

type RowState = 'done' | 'bad' | 'now' | 'todo';
interface Row { key: string; title: ReactNode; sub: ReactNode; state: RowState; value?: ReactNode }
type Done = { via: 'elefin' | 'code' | 'background'; status: AccessStatusDto | null };
type Note = { tone: 'mut' | 'bad' | 'ok'; text: ReactNode } | null;

export interface AccessGateProps {
  gate: Gate;
  email: string;
  /** blocked: can't be closed; preview: opened early from the pill. */
  mode: 'blocked' | 'preview';
  /** Preview end on this device's clock (preview mode). */
  deadline: number | null;
  /** The app noticed access came back on its own (a background check found them). */
  unlocked: boolean;
  onAccept: (s: AccessStatusDto) => void;
  onRefresh: () => Promise<AccessStatusDto | null>;
  onClose: () => void;
  onSignOut: () => void;
}

export function useNow(on: boolean, every = 1000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    const t = setInterval(() => setNow(Date.now()), every);
    return () => clearInterval(t);
  }, [on, every]);
  return now;
}

export const clock = (ms: number): string => {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

function ago(iso: string | null, now: number): string | null {
  if (!iso) return null;
  const m = Math.round((now - Date.parse(iso)) / 60_000);
  if (!Number.isFinite(m)) return null;
  if (m < 1) return 'Checked just now';
  if (m < 60) return `Checked ${m} min ago`;
  const h = Math.round(m / 60);
  return h < 24 ? `Checked ${h} h ago` : `Checked ${Math.round(h / 24)} d ago`;
}

/** A gate that passes (in for now) or is gone means they're in. */
const isIn = (s: AccessStatusDto) => s.status === 'FULL_ACCESS' && s.gate?.state !== 'preview';

export default function AccessGate({ gate, email, mode, deadline, unlocked, onAccept, onRefresh, onClose, onSignOut }: AccessGateProps) {
  const [opened, setOpened] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<Note>(null);
  const [done, setDone] = useState<Done | null>(null);
  const [codeOpen, setCodeOpen] = useState(false);
  const alive = useRef(true);
  const primary = useRef<HTMLElement | null>(null);
  const now = useNow(mode === 'preview' || !!gate.checkedAt, mode === 'preview' ? 1000 : 30_000);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useEffect(() => { primary.current?.focus({ preventScroll: true }); }, [done]);
  // Esc closes only what can be closed.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && mode === 'preview' && !done) onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [mode, done, onClose]);

  const finished: Done | null = done ?? (unlocked ? { via: 'background', status: null } : null);
  const partner = gate.partner;
  const reason = gate.reason ?? 'not_registered';
  const url = gate.signupUrl;
  const checked = ago(gate.checkedAt, now);
  const left = mode === 'preview' && deadline != null ? deadline - now : null;

  async function checkNow() {
    setBusy(true);
    setNote({ tone: 'mut', text: 'Asking Elefin…' });
    try {
      const s = await accessApi.verifyElefin({ email });
      if (!alive.current) return;
      if (isIn(s)) { setDone({ via: 'elefin', status: s }); setNote(null); return; }
      onAccept(s); // the gate may have changed (reason, preview time)
      setNote(reason === 'on_hold'
        ? { tone: 'bad', text: 'Still on hold at Elefin.' }
        : reason === 'not_under_ib'
          ? { tone: 'bad', text: <>Elefin still doesn’t list <b>{email}</b> under us.</> }
          : reason === 'unconfirmed'
            ? { tone: 'mut', text: <>Elefin hasn’t confirmed <b>{email}</b> under us yet. We keep checking.</> }
          : { tone: 'mut', text: 'Not listed yet. A new Elefin account can take a few minutes to show up; we keep checking.' });
    } catch (e) {
      if (alive.current) setNote({ tone: 'bad', text: e instanceof Error ? e.message : 'Couldn’t reach Elefin. Try again in a minute.' });
    } finally {
      if (alive.current) setBusy(false);
    }
  }

  async function joined() {
    const s = await onRefresh();
    if (!alive.current) return;
    if (s && isIn(s)) { setDone({ via: 'code', status: s }); setNote(null); setCodeOpen(false); }
    else setNote({ tone: 'mut', text: 'Linked. Elefin hasn’t confirmed you under us yet, so the app stays locked until it does.' });
  }

  function finish() {
    if (finished?.status) onAccept(finished.status);
    onClose();
  }

  // ── What the window shows ──
  const openChip = url
    ? <span className="axbtn is-hover ag-open">Open<ArrowUpRight size={11} weight="bold" />{!opened && <Cursor className="ag-cur" />}</span>
    : null;
  const notFound = <span className="axchip ag-chip-bad">Not found</span>;
  let rows: Row[];
  if (finished) {
    rows = [
      { key: 'p', title: partner ? `Linked to ${partner.name}` : 'Elefin account under TRADElogs', sub: partner?.code ? `Code ${partner.code}` : 'Found by Elefin', state: 'done' },
      { key: 'e', title: 'Under our IB at Elefin', sub: email, state: finished.via === 'code' ? 'now' : 'done', value: finished.via === 'code' ? <span className="axchip">Checking</span> : <span className="axchip ok"><Check size={11} weight="bold" />Listed</span> },
      { key: 'u', title: 'TRADElogs unlocked', sub: 'Journal, analytics, calendar, coach', state: 'done' },
    ];
  } else if (reason === 'on_hold') {
    rows = [
      { key: 'p', title: `Linked to ${partner?.name ?? 'your partner'}`, sub: partner?.code ? `Code ${partner.code}` : '', state: 'done' },
      { key: 'e', title: 'Under our IB at Elefin', sub: email, state: 'done' },
      { key: 'a', title: 'Active at Elefin', sub: 'Suspended or inactive right now', state: 'bad', value: <span className="axchip ag-chip-bad">On hold</span> },
    ];
  } else if (reason === 'unconfirmed') {
    rows = [
      { key: 'p', title: `Linked to ${partner?.name ?? 'your partner'}`, sub: partner?.code ? `Code ${partner.code}` : '', state: 'done' },
      { key: 'e', title: 'Under our IB at Elefin', sub: email, state: 'now', value: <span className="axchip">Not confirmed yet</span> },
      { key: 'o', title: 'No Elefin account yet?', sub: 'Open it through our link, same email', state: 'todo', value: openChip },
    ];
  } else if (reason === 'not_under_ib') {
    rows = [
      { key: 'p', title: `Linked to ${partner?.name ?? 'your partner'}`, sub: partner?.code ? `Code ${partner.code}` : '', state: 'done' },
      { key: 'e', title: 'Under our IB at Elefin', sub: email, state: 'bad', value: notFound },
      { key: 'o', title: 'Open it through our link', sub: 'With this same email', state: 'now', value: openChip },
    ];
  } else {
    rows = [
      {
        key: 'o', title: 'Elefin account under TRADElogs', state: 'now', value: openChip ?? (gate.checkedAt ? notFound : null),
        sub: gate.checkedAt ? <span className="ag-miss">Not found for this email yet</span> : url ? 'Open it through our link' : 'Ask a TRADElogs partner for the link',
      },
      { key: 'e', title: 'Same email as here', sub: email, state: 'todo' },
      { key: 'u', title: 'Unlocks by itself', sub: 'Usually minutes after you open it', state: 'todo' },
    ];
  }

  // ── Words ──
  const kicker = finished
    ? 'Confirmed'
    : mode === 'preview'
      ? <>Free preview · <span className="ag-m">{left != null ? clock(left) : ''}</span> left</>
      : reason === 'not_registered' ? 'Free preview ended' : reason === 'on_hold' ? 'Account on hold' : reason === 'unconfirmed' ? 'Waiting on Elefin' : 'Not under our IB';
  const title = finished
    ? <>You’re <em>in</em>.</>
    : reason === 'not_registered'
      ? <>You’re not registered <em>with&nbsp;us</em> yet.</>
      : reason === 'not_under_ib'
        ? <>Your Elefin account isn’t <em>under&nbsp;us</em>.</>
        : reason === 'unconfirmed'
          ? <>We couldn’t <em>confirm</em> you&nbsp;yet.</>
          : <>Your Elefin account is on&nbsp;hold.</>;
  const lede = finished
    ? finished.via === 'code'
      ? <>You’re linked to {partner?.name ?? 'your partner'}. Elefin confirms in the background; keep going.</>
      : <>Elefin lists you under TRADElogs. Everything is unlocked, free.</>
    : reason === 'not_registered'
      ? <>Open your Elefin account under TRADElogs and the whole platform is free for you.</>
      : reason === 'not_under_ib'
        ? <>Elefin doesn’t list your email under our IB. Open your account through our link, with this email, and TRADElogs unlocks free.</>
        : reason === 'unconfirmed'
          ? <>Elefin hasn’t confirmed this email under our IB yet. Already have your account under us? Check again. If not, open one through our link.</>
        : <>You’re under {partner?.name ?? 'us'} at Elefin, but the account is suspended or inactive. Access comes back once it’s active.</>;

  // ── Actions ──
  const checkLabel = busy ? 'Checking…' : opened ? 'I’ve opened it, check now' : reason === 'not_registered' ? 'I already have one, check' : 'Check again';
  let acts: ReactNode;
  if (finished) {
    acts = <button ref={el => { primary.current = el; }} type="button" className="x-btn x-btn--hi x-btn--lg x-btn--full" onClick={finish} data-testid="gate-continue">Continue</button>;
  } else if (reason === 'on_hold' || !url) {
    acts = <button ref={el => { primary.current = el; }} type="button" className="x-btn x-btn--hi x-btn--lg x-btn--full" onClick={() => void checkNow()} disabled={busy} data-testid="gate-check">{busy ? 'Checking…' : 'Check again'}</button>;
  } else {
    const link = (
      <a ref={el => { primary.current = el; }} key="open" href={url} target="_blank" rel="noopener noreferrer" onClick={() => { setOpened(true); setNote(null); }}
        className={`x-btn x-btn--lg x-btn--full${opened ? '' : ' x-btn--hi'}`} data-testid="gate-open">
        {opened ? 'Open the link again' : 'Open Elefin account'}<ArrowUpRight size={16} weight="bold" />
      </a>
    );
    const check = (
      <button key="check" type="button" className={`x-btn x-btn--lg x-btn--full${opened ? ' x-btn--hi' : ''}`} onClick={() => void checkNow()} disabled={busy} data-testid="gate-check">{checkLabel}</button>
    );
    acts = opened ? [check, link] : [link, check];
  }

  return (
    <div className="v6 ag-root">
      <div className={`ag-scrim${mode === 'preview' && !finished ? ' is-soft' : ''}`} onClick={e => { if (e.target === e.currentTarget && mode === 'preview' && !finished) onClose(); }}>
        <div className={`ag-dlg is-${finished ? 'done' : mode === 'preview' ? 'preview' : reason}`} role="dialog" aria-modal="true" aria-labelledby="ag-title" aria-describedby="ag-lede" data-testid="access-gate" data-reason={finished ? 'done' : reason} data-mode={mode}>
          {mode === 'preview' && !finished && (
            <button type="button" className="ag-x" onClick={onClose} aria-label="Close, keep exploring" data-testid="gate-close"><X size={16} weight="bold" /></button>
          )}
          <div className="ag-copy">
            <p className="ag-kicker"><i aria-hidden />{kicker}</p>
            <h2 id="ag-title">{title}</h2>
            <p id="ag-lede" className="ag-lede">{lede}</p>

            <div className="ag-art">
              <Win className="axwin--path ag-win" title="Your access" right={<span className="ag-who">{email}</span>}>
                <ol className="axpath ag-path">
                  {rows.map(r => (
                    <li key={r.key} className={r.state}>
                      <span className={`axbox${r.state === 'done' ? ' on' : r.state === 'bad' ? ' ag-box-bad' : r.state === 'now' ? ' ag-box-now' : ''}`} aria-hidden>
                        {r.state === 'done' ? <Check size={11} weight="bold" /> : r.state === 'bad' ? <X size={10} weight="bold" /> : null}
                      </span>
                      <span className="axpath-t"><b>{r.title}</b>{r.sub && <small>{r.sub}</small>}</span>
                      <span className="axpath-v">{r.value}</span>
                    </li>
                  ))}
                </ol>
                <div className={`axpath-f ag-bar${finished ? ' is-done' : ''}`}>
                  <span><LockSimpleOpen size={14} weight="bold" />{finished ? 'Unlocked' : 'Free for traders under our IB'}</span>
                  {!finished && checked && <small className="ag-bar-r">{checked}</small>}
                </div>
              </Win>
            </div>

            <div className="ag-acts">{acts}</div>
            <p className={`ag-st${note ? ` ${note.tone}` : ''}`} role="status" aria-live="polite">{note?.text}</p>

            {!finished && (
              <div className="ag-foot">
                {reason === 'not_registered' && !partner && (
                  codeOpen
                    ? <CodeForm onJoined={() => void joined()} onCancel={() => setCodeOpen(false)} />
                    : <button type="button" onClick={() => setCodeOpen(true)} data-testid="gate-code">Have a partner code?</button>
                )}
                {!codeOpen && (mode === 'preview'
                  ? <button type="button" onClick={onClose} data-testid="gate-later">Keep exploring</button>
                  : <button type="button" onClick={onSignOut} data-testid="gate-signout">Sign out</button>)}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

/** No partner yet: type their code (links once, for good). */
function CodeForm({ onJoined, onCancel }: { onJoined: () => void; onCancel: () => void }) {
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { input.current?.focus(); }, []);
  async function submit(e: FormEvent) {
    e.preventDefault();
    const c = code.trim();
    if (!c) return;
    setBusy(true); setErr('');
    try { await ibApi.join(c); onJoined(); } catch (x) { setErr(x instanceof Error ? x.message : 'That code didn’t work.'); } finally { setBusy(false); }
  }
  return (
    <form className="ag-code" onSubmit={submit}>
      <div className="ag-code-r">
        <input ref={input} className="x-input" value={code} onChange={e => setCode(e.target.value.toUpperCase())} placeholder="Partner code"
          aria-label="Partner code" autoCapitalize="characters" autoComplete="off" spellCheck={false} maxLength={32} aria-invalid={err ? true : undefined} data-testid="gate-code-input" />
        <button type="submit" className="x-btn x-btn--hi" disabled={busy || !code.trim()} data-testid="gate-code-link">{busy ? 'Linking…' : 'Link'}</button>
        <button type="button" className="x-btn" onClick={onCancel}>Cancel</button>
      </div>
      {err && <p className="ag-st bad">{err}</p>}
    </form>
  );
}

/** Bottom pill while a free preview runs: time left, and a way to the popup now. */
export function PreviewPill({ deadline, onOpen }: { deadline: number; onOpen: () => void }) {
  const now = useNow(true);
  const left = deadline - now;
  return (
    <div className={`v6 ag-pill${left <= 30_000 ? ' is-late' : ''}`} role="status" data-testid="gate-pill">
      <i aria-hidden />
      <span className="ag-pill-t">Free preview</span>
      <b className="ag-m" aria-label={`${clock(left)} left`}>{clock(left)}</b>
      <button type="button" onClick={onOpen} data-testid="gate-pill-open">Get full access<ArrowUpRight size={13} weight="bold" /></button>
    </div>
  );
}

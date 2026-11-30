'use client';

// The soft gate's popup (ACCESS_SOFT_GATE). It sits over the app, which stays visible behind
// a blur but can't be used (AppShell makes it inert). It locks for one of three reasons:
//   not_registered — no partner, and the free preview is over;
//   not_under_ib   — joined through a partner, but Elefin doesn't list them under the IB;
//   on_hold        — listed under the IB, but Elefin has the account suspended or inactive;
//   unconfirmed    — linked to a partner, but Elefin hasn't confirmed them yet (a code typed
//                    after the preview ended, or no answer within the grace period).
// The preview pill opens the same popup early (closable then).
// One centred card, tinted by where they stand (green: in; amber: waiting or a preview
// running out; red: locked): the TRADElogs mark with a status badge, a short headline, and
// the three steps to get in as a rolling list (partner, Elefin, TRADElogs) with the
// current one lit and its ring live: counting down the preview, spinning while Elefin is
// asked, full when settled. Two buttons at the bottom.
import { useEffect, useRef, useState, type CSSProperties, type FormEvent, type ReactNode } from 'react';
import { ArrowUpRight, Check, Handshake, Hourglass, LockSimple, LockSimpleOpen, ShieldCheck, ShieldWarning, X } from '@phosphor-icons/react';
import { accessApi, type AccessGate as Gate, type AccessStatusDto } from '@/lib/access-api';
import { ibApi } from '@/lib/ib-api';
import LogoMark from '@/components/logo-mark';
import ConnectBrokerModal from '@/components/connect-broker-modal';
import { isSampleMode } from '@/lib/sample-mode';
import { ElefinMark } from '@/components/v6/brand/elefin-mark';
import '@/styles/v6/gate.css';

type Tone = 'ok' | 'warn' | 'bad';
type RowState = 'done' | 'bad' | 'now' | 'todo';
type RingKind = 'count' | 'spin' | 'full' | 'none';
interface Row { key: string; icon: ReactNode; label: ReactNode; value: ReactNode; state: RowState; ring: RingKind; frac?: number }

/** The ring at the end of a row: a countdown, a spinner, or a settled full circle. */
function Ring({ kind, frac = 1, state }: { kind: RingKind; frac?: number; state: RowState }) {
  const r = 11, c = 2 * Math.PI * r;
  const off = kind === 'count' ? c * (1 - Math.max(0, Math.min(1, frac))) : kind === 'spin' ? c * 0.7 : kind === 'full' ? 0 : c;
  return (
    <span className={`ag-ring is-${kind} s-${state}`} aria-hidden>
      <svg className="ag-ring-svg" width="30" height="30" viewBox="0 0 30 30"><circle cx="15" cy="15" r={r} className="ag-ring-t" /><circle cx="15" cy="15" r={r} className="ag-ring-v" style={{ strokeDasharray: c, strokeDashoffset: off } as CSSProperties} /></svg>
      {state === 'done' && <Check size={12} weight="bold" />}
      {state === 'bad' && kind === 'full' && <X size={11} weight="bold" />}
    </span>
  );
}
type Done = { via: 'elefin' | 'code' | 'demo' | 'background'; status: AccessStatusDto | null };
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
  const [demoOpen, setDemoOpen] = useState(false);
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

  // An Elefin demo (practice) account lets them in on its own: no partner or IB check.
  async function demoConnected() {
    setDemoOpen(false);
    const s = await onRefresh();
    if (!alive.current) return;
    if (s && isIn(s)) { setDone({ via: 'demo', status: s }); setNote(null); setCodeOpen(false); }
    else setNote({ tone: 'mut', text: 'Demo account connected. Access can take a moment to open; try Check again.' });
  }

  function finish() {
    if (finished?.status) onAccept(finished.status);
    // A page showing sample data reloads on the account they just connected.
    if (finished?.via === 'demo' && isSampleMode()) { window.location.reload(); return; }
    onClose();
  }

  // ── Tone, badge, rows ──
  const tone: Tone = finished ? 'ok' : mode === 'preview' || reason === 'unconfirmed' || reason === 'on_hold' ? 'warn' : 'bad';
  const badge = finished ? <ShieldCheck size={14} weight="fill" /> : mode === 'preview' ? <Hourglass size={13} weight="fill" /> : tone === 'warn' ? <ShieldWarning size={14} weight="fill" /> : <LockSimple size={13} weight="fill" />;
  const total = Math.max(1, gate.previewMinutes) * 60_000;
  const elefin: Pick<Row, 'value' | 'state' | 'ring'> = finished
    ? finished.via === 'code' ? { value: 'Checking', state: 'now', ring: 'spin' } : finished.via === 'demo' ? { value: 'Demo account', state: 'done', ring: 'full' } : { value: 'Confirmed', state: 'done', ring: 'full' }
    : busy ? { value: 'Checking…', state: 'now', ring: 'spin' }
      : reason === 'on_hold' ? { value: 'On hold', state: 'bad', ring: 'full' }
        : reason === 'not_under_ib' ? { value: 'Not under us', state: 'bad', ring: 'full' }
          : reason === 'unconfirmed' ? { value: 'Not confirmed', state: 'now', ring: 'spin' }
            : gate.checkedAt ? { value: 'Not found', state: 'bad', ring: 'full' } : { value: 'No account yet', state: 'now', ring: 'none' };
  const rows: Row[] = [
    { key: 'p', icon: <Handshake size={20} weight="bold" />, label: 'Partner', value: partner?.name ?? partner?.code ?? 'None yet', state: partner || finished ? 'done' : 'todo', ring: partner || finished ? 'full' : 'none' },
    { key: 'e', icon: <ElefinMark size={26} />, label: <>Elefin · <span className="ag-mail">{email}</span></>, ...elefin },
    {
      key: 'a', icon: finished ? <LockSimpleOpen size={20} weight="bold" /> : <LockSimple size={20} weight="bold" />, label: 'TRADElogs',
      value: finished ? 'Unlocked' : left != null ? <span className="ag-m">{clock(left)}</span> : 'Locked',
      state: finished ? 'done' : left != null ? 'now' : 'bad', ring: finished ? 'full' : left != null ? 'count' : 'full', frac: left != null ? left / total : 1,
    },
  ];
  const active = finished || left != null ? 2 : 1;

  // ── Words ──
  const title = finished
    ? <>You’re in.</>
    : reason === 'not_registered'
      ? <>You’re not registered with us yet</>
      : reason === 'not_under_ib'
        ? <>Your Elefin account isn’t under us</>
        : reason === 'unconfirmed'
          ? <>We couldn’t confirm you yet</>
          : <>Your Elefin account is on hold</>;
  const lede = finished
    ? finished.via === 'code'
      ? <>You’re linked to {partner?.name ?? 'your partner'}. Elefin confirms in the background; keep going.</>
      : finished.via === 'demo'
        ? <>Your Elefin demo account is connected. Everything is unlocked, free.</>
      : <>Elefin lists you under TRADElogs. Everything is unlocked, free.</>
    : reason === 'not_registered'
      ? <>TRADElogs is free for traders under our IB at Elefin. Open your account through our link and it unlocks.</>
      : reason === 'not_under_ib'
        ? <>Elefin doesn’t list your email under our IB. Open your account through our link, with this email, and TRADElogs unlocks free.</>
        : reason === 'unconfirmed'
          ? <>Elefin hasn’t confirmed this email under our IB yet. Already under us? Check again. If not, open an account through our link.</>
          : <>You’re under {partner?.name ?? 'us'} at Elefin, but the account is suspended or inactive. Access comes back once it’s active.</>;
  const line: { tone: 'mut' | Tone; text: ReactNode } = note ? { tone: note.tone === 'ok' ? 'ok' : note.tone === 'bad' ? 'bad' : 'mut', text: note.text }
    : finished ? { tone: 'ok', text: 'Everything is unlocked.' }
      : mode === 'preview' ? { tone: 'warn', text: 'When the timer ends, TRADElogs locks until Elefin lists you under us.' }
        : { tone, text: reason === 'on_hold' ? 'Access comes back when your Elefin account is active.' : reason === 'unconfirmed' ? 'We keep checking with Elefin in the background.' : 'TRADElogs stays locked until Elefin lists you under our IB.' };

  // ── Actions ──
  const checkLabel = busy ? 'Checking…' : opened ? 'I’ve opened it, check' : reason === 'not_registered' ? 'I have one, check' : 'Check again';
  let acts: ReactNode;
  if (finished) {
    acts = <button ref={el => { primary.current = el; }} type="button" className="ag-b ag-b--hi ag-b--wide" onClick={finish} data-testid="gate-continue">Continue</button>;
  } else {
    const link = url ? (
      <a ref={el => { if (!opened) primary.current = el; }} key="open" href={url} target="_blank" rel="noopener noreferrer" onClick={() => { setOpened(true); setNote(null); }}
        className={`ag-b ag-b--elefin${opened ? ' ag-b--lo' : ' ag-b--hi'}`} data-testid="gate-open">
        {opened ? 'Open link again' : 'Open Elefin account'}<ArrowUpRight size={15} weight="bold" />
      </a>
    ) : null;
    const check = (
      <button ref={el => { if (opened || !url) primary.current = el; }} key="check" type="button" className={`ag-b${opened || !url ? ' ag-b--hi' : ' ag-b--lo'}`} onClick={() => void checkNow()} disabled={busy} data-testid="gate-check">{checkLabel}</button>
    );
    const later = <button key="later" type="button" className="ag-b ag-b--lo" onClick={onClose} data-testid="gate-later">Keep exploring</button>;
    if (mode === 'preview') acts = [later, link ?? check];
    else if (reason === 'on_hold' || !link) acts = [<button key="out" type="button" className="ag-b ag-b--lo" onClick={onSignOut} data-testid="gate-signout">Sign out</button>, check];
    else acts = opened ? [link, check] : [check, link];
  }

  const canCode = reason === 'not_registered' && !partner;
  // Locked with both buttons taken by Elefin: sign-out goes under them.
  const outInFoot = mode !== 'preview' && !(reason === 'on_hold' || !url);

  return (
    <div className="v6 ag-root">
      <div className={`ag-scrim${mode === 'preview' && !finished ? ' is-soft' : ''}`} onClick={e => { if (e.target === e.currentTarget && mode === 'preview' && !finished) onClose(); }}>
        <div className={`ag-dlg t-${tone}`} role="dialog" aria-modal="true" aria-labelledby="ag-title" aria-describedby="ag-lede" data-testid="access-gate" data-reason={finished ? 'done' : reason} data-mode={mode}>
          {mode === 'preview' && !finished && (
            <button type="button" className="ag-x" onClick={onClose} aria-label="Close, keep exploring" data-testid="gate-close"><X size={16} weight="bold" /></button>
          )}
          <div className="ag-av" aria-hidden><span className="ag-av-i"><LogoMark size={34} title="" /></span><i className="ag-badge">{badge}</i></div>
          <h2 id="ag-title">{title}</h2>
          <p id="ag-lede" className="ag-lede">{lede}</p>

          <ol className="ag-roll" style={{ '--active': active } as CSSProperties} aria-label="Your access">
            {rows.map((r, i) => (
              <li key={r.key} className={`ag-row s-${r.state}${i === active ? ' on' : ''}`} style={{ '--i': i } as CSSProperties}>
                <span className={`ag-tile ag-tile--${r.key}`}>{r.icon}</span>
                <span className="ag-rt"><small>{r.label}</small><b>{r.value}</b></span>
                <Ring kind={r.ring} frac={r.frac} state={r.state} />
              </li>
            ))}
          </ol>
          <p className="ag-sub">{!finished && checked ? `${checked} with Elefin.` : 'Free for traders under our IB at Elefin.'}</p>

          <p className={`ag-line t-${line.tone}`} role="status" aria-live="polite">{line.text}</p>
          <div className={`ag-acts${Array.isArray(acts) ? '' : ' one'}`}>{acts}</div>

          {!finished && (
            <div className="ag-foot">
              {canCode && (codeOpen
                ? <CodeForm onJoined={() => void joined()} onCancel={() => setCodeOpen(false)} />
                : <button type="button" onClick={() => setCodeOpen(true)} data-testid="gate-code">Have a partner code?</button>)}
              {!codeOpen && <button type="button" onClick={() => setDemoOpen(true)} data-testid="gate-demo">Use an Elefin demo account</button>}
              {outInFoot && !codeOpen && <button type="button" onClick={onSignOut} data-testid="gate-signout">Sign out</button>}
            </div>
          )}
        </div>
      </div>
      {demoOpen && <ConnectBrokerModal initialBroker="Elefin" initialServer="Elefin-Demo" overGate onClose={() => setDemoOpen(false)} onConnected={() => void demoConnected()} />}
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

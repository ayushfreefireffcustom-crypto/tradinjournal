'use client';

// A page built from the trader's own trades, before they've connected MT5: the page itself
// on demo data (a still captured from the app, dark and light), fading out, with one card
// over it saying what fills in and a button to connect. Every other page works as usual.
import Link from '@/components/v6/ui/link';
import { ArrowRight, LockSimple, Plugs } from '@phosphor-icons/react';
import '@/styles/v6/no-broker.css';

export const NO_BROKER_PAGES: Record<string, { title: string; line: string }> = {
  '/dashboard': { title: 'Your dashboard fills in from your trades', line: 'P&L, win rate, leaks and your next review, the minute MT5 is connected.' },
  '/trades': { title: 'Every trade, graded', line: 'Your MT5 history lands here with a grade and the rule each trade broke.' },
  '/analytics': { title: 'Where you make and lose money', line: 'By symbol, session, weekday and habit, from your own trades.' },
  '/calendar': { title: 'Your month at a glance', line: 'Each day’s P&L and trades, colour by colour.' },
  '/journal': { title: 'A note on every trade', line: 'Review each trade on its chart and keep what you learn.' },
  '/coach': { title: 'A coach that knows your trades', line: 'Ask about your leaks, sessions and sizing. It answers from your history.' },
};

export default function NoBrokerPreview({ path }: { path: string }) {
  const copy = NO_BROKER_PAGES[path];
  if (!copy) return null;
  const key = path.slice(1);
  return (
    <div className="v6 nb" data-testid="no-broker-preview">
      <div className="nb-shot" aria-hidden>
        <img className="nb-img nb-dark" src={`/previews/${key}-dark.webp`} alt="" width={1722} height={1218} decoding="async" />
        <img className="nb-img nb-light" src={`/previews/${key}-light.webp`} alt="" width={1722} height={1218} decoding="async" />
        <span className="nb-tag"><i />Demo data</span>
      </div>
      <section className="nb-card" aria-labelledby="nb-t">
        <span className="nb-ic" aria-hidden><Plugs size={24} weight="duotone" /></span>
        <div className="nb-t">
          <h2 id="nb-t">{copy.title}</h2>
          <p>{copy.line}</p>
        </div>
        <div className="nb-acts">
          <Link href="/charts" className="nb-b">Explore charts</Link>
          <Link href="/brokers" className="nb-b nb-b--hi" data-testid="no-broker-connect">Connect MT5<ArrowRight size={15} weight="bold" /></Link>
        </div>
        <small className="nb-safe"><LockSimple size={12} weight="bold" aria-hidden />Read-only. TRADElogs can never trade or move funds.</small>
      </section>
    </div>
  );
}

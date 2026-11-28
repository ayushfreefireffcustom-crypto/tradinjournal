'use client';

// A page built from the trader's own trades, before MT5 is connected: the page itself on
// sample data (a still captured from the app, dark and light), shown plainly, with one
// thin line above it saying so. Connecting is the Connect MT5 button already in the top
// bar. No card, no badge, no headline.
import '@/styles/v6/no-broker.css';

export const NO_BROKER_PAGES: Record<string, string> = {
  '/dashboard': 'Sample dashboard. Yours fills in once MT5 is connected.',
  '/trades': 'Sample trades. Your MT5 history lands here, graded.',
  '/analytics': 'Sample numbers. Yours come from your own trades.',
  '/calendar': 'Sample month. Your days fill in from MT5.',
  '/journal': 'Sample journal. Your own trades get reviewed here.',
  '/coach': 'Sample chat. The coach answers from your trades.',
};

export default function NoBrokerPreview({ path }: { path: string }) {
  const line = NO_BROKER_PAGES[path];
  if (!line) return null;
  const key = path.slice(1);
  return (
    <div className="v6 nb" data-testid="no-broker-preview">
      <div className="nb-bar" role="note">
        <span className="nb-dot" aria-hidden />
        <span className="nb-line">{line}</span>
      </div>
      <div className="nb-shot" aria-hidden>
        <img className="nb-img nb-dark" src={`/previews/${key}-dark.webp`} alt="" width={1722} height={1218} decoding="async" />
        <img className="nb-img nb-light" src={`/previews/${key}-light.webp`} alt="" width={1722} height={1218} decoding="async" />
      </div>
    </div>
  );
}

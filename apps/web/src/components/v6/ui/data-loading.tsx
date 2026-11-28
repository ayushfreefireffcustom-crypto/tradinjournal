'use client';

// Loading state for data fetched from outside (exchanges, news, the options venue): the
// shape of what's coming (rows, or tiles) breathing softly, a thin line running along the
// top, and one quiet note saying what's being fetched. After a while the note says so
// honestly instead of leaving a blank card.
import { useEffect, useState } from 'react';
import '@/styles/v6/data-loading.css';

export default function DataLoading({ label, kind = 'rows', count = 7, height, slowAfterMs = 9000 }: {
  /** What's being fetched, e.g. "Scanning the top 100 pairs on Binance". */
  label: string;
  kind?: 'rows' | 'tiles' | 'chart';
  count?: number;
  /** Fixed height for a chart-shaped block. */
  height?: number;
  slowAfterMs?: number;
}) {
  const [slow, setSlow] = useState(false);
  useEffect(() => { const t = setTimeout(() => setSlow(true), slowAfterMs); return () => clearTimeout(t); }, [slowAfterMs]);
  return (
    <div className={`dl dl--${kind}`} role="status" aria-live="polite" aria-busy="true" style={height ? { minHeight: height } : undefined}>
      <span className="dl-run" aria-hidden />
      <p className="dl-note"><i aria-hidden />{slow ? `${label}. It’s slower than usual, hang on.` : `${label}…`}</p>
      {kind === 'rows' && (
        <ol className="dl-rows" aria-hidden>
          {Array.from({ length: count }).map((_, i) => (
            <li key={i} style={{ animationDelay: `${i * 70}ms` }}>
              <b className="dl-av" /><span className="dl-tx"><i style={{ width: `${46 + ((i * 37) % 30)}%` }} /><i style={{ width: `${24 + ((i * 23) % 20)}%` }} /></span>
              <span className="dl-num"><i /><i /></span>
            </li>
          ))}
        </ol>
      )}
      {kind === 'tiles' && (
        <div className="dl-tiles" aria-hidden>
          {Array.from({ length: count }).map((_, i) => (
            <div key={i} style={{ animationDelay: `${i * 60}ms` }}><i /><b /><i /></div>
          ))}
        </div>
      )}
      {kind === 'chart' && (
        <div className="dl-chart" aria-hidden>
          <svg viewBox="0 0 400 120" preserveAspectRatio="none"><path d="M0 92 C40 88 60 70 90 74 S140 96 170 80 220 40 250 46 300 70 330 52 380 24 400 30" /></svg>
        </div>
      )}
    </div>
  );
}

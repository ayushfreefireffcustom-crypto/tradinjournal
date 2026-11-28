'use client';

// Decides, before a page mounts, whether it runs on the trader's own data or on sample
// data (lib/sample-mode). Only the pages in SAMPLE_PAGES, only for a signed-in trader with
// no broker. The broker list is checked once on the way into those pages.
import { createContext, useEffect, useReducer, useRef, type ReactNode } from 'react';
import { usePathname } from 'next/navigation';
import { LoadingScreen } from '@/components/loader';
import { SAMPLE_PAGES, isSampleMode, liveFetch, setSampleMode } from '@/lib/sample-mode';

export const SampleContext = createContext(false);

const USE_MOCKS = process.env.NEXT_PUBLIC_USE_MOCKS === 'true';
const API = process.env.NEXT_PUBLIC_API_URL || '';

export default function SampleGate({ children }: { children: ReactNode }) {
  const path = usePathname();
  const want = !USE_MOCKS && path in SAMPLE_PAGES;
  // null: not checked since we came onto these pages; true/false: the trader has no broker.
  const zero = useRef<boolean | null>(null);
  const [, rerender] = useReducer((x: number) => x + 1, 0);

  // Leaving the sample pages: back to real data at once, before the next page reads anything.
  if (!want) {
    zero.current = null;
    if (isSampleMode()) setSampleMode(false);
  } else if (zero.current !== null) {
    setSampleMode(zero.current);
  }

  useEffect(() => {
    if (!want || zero.current !== null) return;
    let live = true;
    liveFetch(`${API}/api/accounts`, { credentials: 'include' })
      .then(async r => (r.ok ? ((await r.json()) as { data?: unknown[] }).data ?? [] : null))
      .catch(() => null)
      .then(list => { if (!live) return; zero.current = Array.isArray(list) && list.length === 0; rerender(); });
    return () => { live = false; };
  }, [want, path]);

  if (want && zero.current === null) return <div className="h-dvh w-full"><LoadingScreen /></div>;
  const sample = want && !!zero.current;
  return (
    <SampleContext.Provider value={sample}>
      <div key={sample ? 'sample' : 'live'} style={{ display: 'contents' }}>{children}</div>
    </SampleContext.Provider>
  );
}

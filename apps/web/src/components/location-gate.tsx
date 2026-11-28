'use client';

import { useCallback, useEffect, useState } from 'react';
import { authClient } from '@/lib/auth-client';
import { locationApi } from '@/lib/location-api';
import LocationForm from '@/components/location-form';

// Once the API has said everything is on file, don't ask again each time the shell re-mounts.
let cleared: string | null = null;

/**
 * Blocks the authenticated shell until the trader's name, phone and
 * country + city + postal are on file (GET /api/me/location says which).
 */
export default function LocationGate() {
  const { data: session } = authClient.useSession();
  const userId = session?.user?.id ?? null;

  const [needed, setNeeded] = useState(false);
  const [ready, setReady] = useState(false);
  const [initial, setInitial] = useState<{
    country?: string | null;
    city?: string | null;
    postalCode?: string | null;
    name?: string | null;
    phone?: string | null;
  }>({});

  const check = useCallback(async () => {
    if (!session?.session) {
      setNeeded(false);
      setReady(true);
      return;
    }
    if (userId && cleared === userId) {
      setNeeded(false);
      setReady(true);
      return;
    }
    try {
      const loc = await locationApi.get();
      // An API from before the phone question doesn't send contactComplete: don't ask for
      // what it can't save.
      if (loc.complete && loc.contactComplete !== false) {
        cleared = userId;
        setNeeded(false);
      } else {
        setInitial({ country: loc.country, city: loc.city, postalCode: loc.postalCode, name: loc.name ?? session.user?.name, phone: loc.phone });
        setNeeded(true);
      }
    } catch {
      // Fail closed — require the form if we cannot confirm completeness.
      setNeeded(true);
    } finally {
      setReady(true);
    }
  }, [session?.session, session?.user?.name, userId]);

  useEffect(() => {
    void check();
  }, [check]);

  if (!ready || !needed) return null;

  return (
    <LocationForm
      blocking
      initial={initial}
      onSaved={() => {
        setNeeded(false);
        void check();
      }}
    />
  );
}

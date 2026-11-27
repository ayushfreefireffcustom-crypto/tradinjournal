-- Additive only: the soft access gate.
-- previewStartedAt: first visit of a trader with no partner (their free preview runs from here).
-- elefinCheckedAt: last time a trader with no partner was looked up with the IB's Elefin key.
ALTER TABLE "user_access" ADD COLUMN IF NOT EXISTS "previewStartedAt" TIMESTAMP(3);
ALTER TABLE "user_access" ADD COLUMN IF NOT EXISTS "elefinCheckedAt" TIMESTAMP(3);

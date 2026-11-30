-- Additive only: demo (practice) MT5 accounts, as the bridge reports them.
ALTER TABLE "broker_account" ADD COLUMN IF NOT EXISTS "isDemo" BOOLEAN NOT NULL DEFAULT false;

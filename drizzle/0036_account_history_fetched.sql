ALTER TABLE "finance_accounts" ADD COLUMN "history_fetched_at" timestamp with time zone;--> statement-breakpoint
-- Accounts linked with the first sync already have their full history. Ones
-- added to SimpleFIN later only got the last few days, so they stay null and
-- the next sync reads the rest.
UPDATE "finance_accounts" SET "history_fetched_at" = now()
WHERE "simplefin_id" IS NOT NULL
  AND ("mirror_of_id" IS NOT NULL OR "simplefin_start_date" <= ("created_at" - interval '30 days')::date);

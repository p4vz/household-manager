CREATE TABLE "finance_double_charges" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"first_id" uuid NOT NULL,
	"second_id" uuid NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "finance_accounts" ADD COLUMN "mirror_of_id" uuid;--> statement-breakpoint
ALTER TABLE "finance_accounts" ADD COLUMN "mirror_dismissed" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "finance_double_charges" ADD CONSTRAINT "finance_double_charges_first_id_finance_transactions_id_fk" FOREIGN KEY ("first_id") REFERENCES "public"."finance_transactions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_double_charges" ADD CONSTRAINT "finance_double_charges_second_id_finance_transactions_id_fk" FOREIGN KEY ("second_id") REFERENCES "public"."finance_transactions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "finance_double_charges_pair_uq" ON "finance_double_charges" USING btree ("first_id","second_id");--> statement-breakpoint
-- Card payments from a bank account ("American Express Credit Card",
-- "Synchrony Credit Card", ...) move money between household accounts: they
-- are transfers, not spending (same rule as ingest/merchant.ts).
UPDATE "finance_transactions" SET "is_transfer" = true WHERE "is_transfer" = false AND "merchant" ~* '\mcredit card$';

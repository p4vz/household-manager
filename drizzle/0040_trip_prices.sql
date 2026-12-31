CREATE TABLE "trips_price_checks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"watch_id" uuid NOT NULL,
	"checked_on" date NOT NULL,
	"price" integer NOT NULL,
	"detail" text NOT NULL,
	"typical_low" integer,
	"typical_high" integer
);
--> statement-breakpoint
CREATE TABLE "trips_price_watches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"trip_id" uuid NOT NULL,
	"query" jsonb NOT NULL,
	"starts_on" date NOT NULL,
	"target" integer,
	"url" text,
	"last_tried_on" date,
	"last_error" text,
	"deal_price" integer,
	"deal_on" date,
	"deal_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "trips_price_checks" ADD CONSTRAINT "trips_price_checks_watch_id_trips_price_watches_id_fk" FOREIGN KEY ("watch_id") REFERENCES "public"."trips_price_watches"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trips_price_watches" ADD CONSTRAINT "trips_price_watches_trip_id_trips_trips_id_fk" FOREIGN KEY ("trip_id") REFERENCES "public"."trips_trips"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "trips_price_checks_uq" ON "trips_price_checks" USING btree ("watch_id","checked_on");--> statement-breakpoint
CREATE INDEX "trips_price_watches_trip_idx" ON "trips_price_watches" USING btree ("trip_id");
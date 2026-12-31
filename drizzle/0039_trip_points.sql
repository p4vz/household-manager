CREATE TABLE "trips_points_balances" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"program" text NOT NULL,
	"holder" text NOT NULL,
	"balance" integer NOT NULL,
	"as_of" date NOT NULL
);
--> statement-breakpoint
CREATE TABLE "trips_points_goals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"trip_id" uuid NOT NULL,
	"program" text NOT NULL,
	"needed" integer NOT NULL,
	"label" text,
	"book_by" date NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "trips_points_goals" ADD CONSTRAINT "trips_points_goals_trip_id_trips_trips_id_fk" FOREIGN KEY ("trip_id") REFERENCES "public"."trips_trips"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "trips_points_balances_uq" ON "trips_points_balances" USING btree ("program","holder");--> statement-breakpoint
CREATE INDEX "trips_points_goals_trip_idx" ON "trips_points_goals" USING btree ("trip_id");
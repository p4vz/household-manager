CREATE TABLE "trips_family_tastes" (
	"id" integer PRIMARY KEY DEFAULT 1 NOT NULL,
	"likes" text,
	"dislikes" text
);
--> statement-breakpoint
CREATE TABLE "trips_fare_finds" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"request_id" uuid NOT NULL,
	"place" text NOT NULL,
	"country" text DEFAULT '' NOT NULL,
	"from_airport" text NOT NULL,
	"to_airport" text NOT NULL,
	"leave" date NOT NULL,
	"back" date NOT NULL,
	"price" integer NOT NULL,
	"usual" integer,
	"stops" integer,
	"minutes" integer,
	"airline" text DEFAULT '' NOT NULL,
	"url" text NOT NULL,
	"seen_on" date NOT NULL,
	"confirmed" boolean DEFAULT false NOT NULL,
	"fit" text,
	"why" text DEFAULT '' NOT NULL,
	"hidden" boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE "trips_fare_searches" (
	"request_id" uuid PRIMARY KEY NOT NULL,
	"on" boolean DEFAULT true NOT NULL,
	"scope" jsonb DEFAULT '{"targets":[],"countries":[],"note":""}'::jsonb NOT NULL,
	"scope_of" text,
	"round" integer DEFAULT 0 NOT NULL,
	"last_tried_on" date,
	"last_error" text,
	"history" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"deal_price" integer,
	"deal_on" date,
	"deal_reason" text,
	"deal_label" text
);
--> statement-breakpoint
CREATE TABLE "trips_past_trips" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"place" text NOT NULL,
	"when_text" text,
	"traveler_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"liked" text,
	"disliked" text,
	"trip_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "trips_past_trips_trip_id_unique" UNIQUE("trip_id")
);
--> statement-breakpoint
ALTER TABLE "trips_price_watches" ADD COLUMN "auto" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "trips_price_watches" ADD COLUMN "status" text DEFAULT 'on' NOT NULL;--> statement-breakpoint
ALTER TABLE "trips_price_watches" ADD COLUMN "item_id" uuid;--> statement-breakpoint
ALTER TABLE "trips_travelers" ADD COLUMN "likes" text;--> statement-breakpoint
ALTER TABLE "trips_travelers" ADD COLUMN "dislikes" text;--> statement-breakpoint
ALTER TABLE "trips_trips" ADD COLUMN "watch_deals" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "trips_fare_finds" ADD CONSTRAINT "trips_fare_finds_request_id_trips_plan_requests_id_fk" FOREIGN KEY ("request_id") REFERENCES "public"."trips_plan_requests"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trips_fare_searches" ADD CONSTRAINT "trips_fare_searches_request_id_trips_plan_requests_id_fk" FOREIGN KEY ("request_id") REFERENCES "public"."trips_plan_requests"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trips_past_trips" ADD CONSTRAINT "trips_past_trips_trip_id_trips_trips_id_fk" FOREIGN KEY ("trip_id") REFERENCES "public"."trips_trips"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "trips_fare_finds_uq" ON "trips_fare_finds" USING btree ("request_id","from_airport","to_airport","leave","back");--> statement-breakpoint
ALTER TABLE "trips_price_watches" ADD CONSTRAINT "trips_price_watches_item_id_trips_itinerary_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."trips_itinerary_items"("id") ON DELETE set null ON UPDATE no action;
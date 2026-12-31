CREATE TABLE "trips_open_slots" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"trip_id" uuid NOT NULL,
	"destination_id" uuid,
	"on_date" date NOT NULL,
	"part" text NOT NULL,
	"group_one" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"meet_up" text,
	"ideas_status" text DEFAULT 'none' NOT NULL,
	"ideas_started_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "trips_plan_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"brief" jsonb NOT NULL,
	"status" text DEFAULT 'working' NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"error" text,
	"routes" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"sources" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"trip_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "trips_slot_options" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"slot_id" uuid NOT NULL,
	"title" text NOT NULL,
	"description" text,
	"mood" text,
	"suits" text DEFAULT 'everyone' NOT NULL,
	"hours" double precision,
	"cost" numeric(12, 2),
	"book_ahead" boolean DEFAULT false NOT NULL,
	"picked_for" text,
	"source" text DEFAULT 'person' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "trips_itinerary_items" ADD COLUMN "firmness" text DEFAULT 'flexible' NOT NULL;--> statement-breakpoint
ALTER TABLE "trips_itinerary_items" ADD COLUMN "free_cancel_until" date;--> statement-breakpoint
ALTER TABLE "trips_trips" ADD COLUMN "planning" jsonb;--> statement-breakpoint
ALTER TABLE "trips_open_slots" ADD CONSTRAINT "trips_open_slots_trip_id_trips_trips_id_fk" FOREIGN KEY ("trip_id") REFERENCES "public"."trips_trips"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trips_open_slots" ADD CONSTRAINT "trips_open_slots_destination_id_trips_destinations_id_fk" FOREIGN KEY ("destination_id") REFERENCES "public"."trips_destinations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trips_plan_requests" ADD CONSTRAINT "trips_plan_requests_trip_id_trips_trips_id_fk" FOREIGN KEY ("trip_id") REFERENCES "public"."trips_trips"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trips_slot_options" ADD CONSTRAINT "trips_slot_options_slot_id_trips_open_slots_id_fk" FOREIGN KEY ("slot_id") REFERENCES "public"."trips_open_slots"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "trips_open_slots_trip_idx" ON "trips_open_slots" USING btree ("trip_id","on_date");--> statement-breakpoint
CREATE INDEX "trips_slot_options_slot_idx" ON "trips_slot_options" USING btree ("slot_id");
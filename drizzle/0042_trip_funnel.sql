CREATE TABLE "trips_plan_messages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"request_id" uuid NOT NULL,
	"from" text NOT NULL,
	"text" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "trips_stay_options" (
	"item_id" uuid PRIMARY KEY NOT NULL,
	"checked_on" date NOT NULL,
	"check_in" date NOT NULL,
	"check_out" date NOT NULL,
	"options" jsonb NOT NULL,
	"error" text
);
--> statement-breakpoint
ALTER TABLE "trips_plan_requests" ADD COLUMN "stage" text DEFAULT 'routes' NOT NULL;--> statement-breakpoint
ALTER TABLE "trips_plan_requests" ADD COLUMN "job" jsonb DEFAULT '{"kind":"routes","ideaIds":[]}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "trips_plan_requests" ADD COLUMN "ideas" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "trips_plan_messages" ADD CONSTRAINT "trips_plan_messages_request_id_trips_plan_requests_id_fk" FOREIGN KEY ("request_id") REFERENCES "public"."trips_plan_requests"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trips_stay_options" ADD CONSTRAINT "trips_stay_options_item_id_trips_itinerary_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."trips_itinerary_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "trips_plan_messages_request_idx" ON "trips_plan_messages" USING btree ("request_id","created_at");
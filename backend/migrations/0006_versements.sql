ALTER TABLE "payout_requests" ADD COLUMN "destination" text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "payout_method" text;